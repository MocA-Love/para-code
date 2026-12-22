/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Microphone and speaker for Para Code's voice agent (ParadisSpeech voice-io).
//
// One AVAudioEngine owns both directions with Voice Processing I/O enabled, so macOS removes the agent's own speech
// from the microphone (echo cancellation) before Para Code hears it. The read-aloud goes through
// AVAudioPlayerNode -> AVAudioUnitTimePitch (the playback speed) -> the main mixer.
//
// stdin, one JSON object per line:
//   {"type":"play","gen":N,"pcm":"<base64 PCM16 LE mono 24 kHz>"}   queue audio for the reply numbered N
//   {"type":"stop","gen":N}     drop everything queued and playing; N is the next reply's number, play lines with a
//                               smaller gen are ignored from now on (sending the same stop twice is harmless)
//   {"type":"rate","value":R}   playback speed (0.5 to 2.0)
//   {"type":"mute","value":B}   stop or resume sending the microphone (push to talk)
//   EOF ends the helper.
// stdout, one JSON object per line:
//   {"type":"ready","voiceProcessing":B,"inputRate":Hz}
//   {"type":"mic","pcm":"<base64 PCM16 LE mono 16 kHz>"}   about every 100 ms while not muted
//   {"type":"played","gen":N}   one queued chunk finished playing
//   {"type":"idle"}             nothing is queued or playing any more
//   {"type":"route"}            the audio devices changed and the engine was rebuilt
//   {"type":"error","code":"micDenied|noInput|engine","message":"..."}
// The contract is mirrored in src/vs/paradis/contrib/voiceAgent/common/paradisVoiceIo.ts.

import AVFoundation
import Foundation

let paradisVoiceIoMicRate: Double = 16_000
let paradisVoiceIoPlayRate: Double = 24_000
let paradisVoiceIoRateRange: ClosedRange<Float> = 0.5...2.0

final class ParadisVoiceIo: @unchecked Sendable {
	private let output = ParadisSpeechOutput.shared
	private let engine = AVAudioEngine()
	private let player = AVAudioPlayerNode()
	private let timePitch = AVAudioUnitTimePitch()
	private let playFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: paradisVoiceIoPlayRate, channels: 1, interleaved: false)!
	private let micFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: paradisVoiceIoMicRate, channels: 1, interleaved: true)!

	/// Guards everything below (stdin thread, tap thread, completion callbacks and the notification all touch it).
	private let lock = NSLock()
	private var generation = 0
	/// Bumped whenever queued audio is thrown away (stop, device change); completions from before are ignored.
	private var epoch = 0
	private var queued = 0
	private var muted = false
	/// Audio work (engine rebuilds, scheduling) runs here, never on the notification's or stdin's thread directly.
	private let queue = DispatchQueue(label: "ParadisVoiceIo")
	private var converter: AVAudioConverter?
	private var monoFormat: AVAudioFormat?

	init(rate: Float) {
		timePitch.rate = ParadisVoiceIo.clampRate(rate)
	}

	static func clampRate(_ rate: Float) -> Float {
		rate.isFinite ? min(max(rate, paradisVoiceIoRateRange.lowerBound), paradisVoiceIoRateRange.upperBound) : 1
	}

	/// Runs until stdin closes. Returns the exit code.
	static func run(rate: Float) async -> Int32 {
		guard await microphoneAllowed() else {
			ParadisSpeechOutput.shared.error("micDenied", "microphone access is not allowed for Para Code")
			return 4
		}
		let io = ParadisVoiceIo(rate: rate)
		do {
			try io.start()
		} catch let failure as ParadisVoiceIoFailure {
			ParadisSpeechOutput.shared.error(failure.code, failure.message)
			return 1
		} catch {
			ParadisSpeechOutput.shared.error("engine", String(describing: error))
			return 1
		}
		let observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: io.engine, queue: nil) { _ in
			io.queue.async { io.rebuild() }
		}
		await io.readCommands()
		NotificationCenter.default.removeObserver(observer)
		io.queue.sync {
			io.engine.inputNode.removeTap(onBus: 0)
			io.player.stop()
			io.engine.stop()
		}
		return 0
	}

	private static func microphoneAllowed() async -> Bool {
		switch AVCaptureDevice.authorizationStatus(for: .audio) {
		case .authorized:
			return true
		case .notDetermined:
			// macOS asks on behalf of the app that started this helper (Para Code).
			return await AVCaptureDevice.requestAccess(for: .audio)
		default:
			return false
		}
	}

	private func start() throws {
		let input = engine.inputNode
		// Must be set before the engine starts; it turns on voice processing for the output side as well.
		do {
			try input.setVoiceProcessingEnabled(true)
		} catch {
			throw ParadisVoiceIoFailure.engine("could not enable voice processing: \(error)")
		}
		// Voice processing lowers every other app's sound by default; keep other apps as they are.
		input.voiceProcessingOtherAudioDuckingConfiguration = AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: false, duckingLevel: .min)

		engine.attach(player)
		engine.attach(timePitch)
		engine.connect(player, to: timePitch, format: playFormat)
		engine.connect(timePitch, to: engine.mainMixerNode, format: playFormat)
		try installTap()
		engine.prepare()
		do {
			try engine.start()
		} catch {
			throw ParadisVoiceIoFailure.engine("could not start the audio engine: \(error)")
		}
		player.play()
		output.send(["type": "ready", "voiceProcessing": input.isVoiceProcessingEnabled, "inputRate": input.outputFormat(forBus: 0).sampleRate])
	}

	private func installTap() throws {
		let input = engine.inputNode
		let format = input.outputFormat(forBus: 0)
		guard format.sampleRate > 0, format.channelCount > 0 else {
			throw ParadisVoiceIoFailure.noInput("no microphone is available")
		}
		// Voice processing can report several channels; the first one carries the processed voice.
		guard let mono = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: format.sampleRate, channels: 1, interleaved: false),
			let resampler = AVAudioConverter(from: mono, to: micFormat)
		else {
			throw ParadisVoiceIoFailure.engine("could not convert the microphone audio")
		}
		resampler.primeMethod = .none
		lock.lock()
		converter = resampler
		monoFormat = mono
		lock.unlock()
		// About 100 ms per callback.
		input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 10), format: format) { [weak self] buffer, _ in
			self?.onMicrophone(buffer)
		}
	}

	/// The devices changed (headphones, a new default input); the engine has stopped, lost its tap and whatever was
	/// queued. Whatever was playing is reported as finished so Para Code does not wait for it.
	private func rebuild() {
		engine.inputNode.removeTap(onBus: 0)
		lock.lock()
		let wasPlaying = queued > 0
		epoch += 1
		queued = 0
		lock.unlock()
		player.stop()
		if wasPlaying {
			output.send(["type": "idle"])
		}
		do {
			try installTap()
			engine.prepare()
			try engine.start()
			player.play()
			output.send(["type": "route"])
		} catch let failure as ParadisVoiceIoFailure {
			output.error(failure.code, failure.message)
		} catch {
			output.error("engine", "could not restart after the audio devices changed: \(error)")
		}
	}

	private func onMicrophone(_ buffer: AVAudioPCMBuffer) {
		lock.lock()
		let skip = muted
		let resampler = converter
		let mono = monoFormat
		lock.unlock()
		guard !skip, let resampler, let mono, let source = buffer.floatChannelData?[0], buffer.frameLength > 0,
			let first = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: buffer.frameLength),
			let target = first.floatChannelData?[0]
		else {
			return
		}
		first.frameLength = buffer.frameLength
		target.update(from: source, count: Int(buffer.frameLength))
		guard let converted = ParadisVoiceIo.convert(first, with: resampler), let samples = converted.int16ChannelData?[0] else {
			return
		}
		let data = Data(bytes: samples, count: Int(converted.frameLength) * MemoryLayout<Int16>.size)
		output.send(["type": "mic", "pcm": data.base64EncodedString()])
	}

	private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter) -> AVAudioPCMBuffer? {
		let ratio = converter.outputFormat.sampleRate / buffer.format.sampleRate
		let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up))
		guard capacity > 0, let output = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: capacity) else {
			return nil
		}
		var consumed = false
		var error: NSError?
		let status = converter.convert(to: output, error: &error) { _, inputStatus in
			if consumed {
				inputStatus.pointee = .noDataNow
				return nil
			}
			consumed = true
			inputStatus.pointee = .haveData
			return buffer
		}
		guard status != .error, output.frameLength > 0 else {
			return nil
		}
		return output
	}

	// MARK: Commands

	private func readCommands() async {
		await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
			let thread = Thread { [self] in
				var pending = Data()
				var chunk = [UInt8](repeating: 0, count: 65_536)
				while true {
					let count = read(STDIN_FILENO, &chunk, chunk.count)
					if count < 0 && errno == EINTR {
						continue
					}
					if count <= 0 {
						break
					}
					pending.append(contentsOf: chunk[0..<count])
					while let newline = pending.firstIndex(of: 0x0A) {
						let line = pending[pending.startIndex..<newline]
						pending.removeSubrange(pending.startIndex...newline)
						handle(line)
					}
				}
				done.resume()
			}
			thread.start()
		}
	}

	private func handle(_ line: Data) {
		guard let command = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any], let type = command["type"] as? String else {
			return
		}
		switch type {
		case "play":
			guard let gen = command["gen"] as? Int, let pcm = command["pcm"] as? String, let data = Data(base64Encoded: pcm) else {
				return
			}
			queue.async { self.play(gen: gen, pcm: data) }
		case "stop":
			let gen = command["gen"] as? Int
			queue.async { self.stop(gen: gen) }
		case "rate":
			if let value = command["value"] as? Double {
				queue.async { self.timePitch.rate = ParadisVoiceIo.clampRate(Float(value)) }
			}
		case "mute":
			if let value = command["value"] as? Bool {
				lock.lock()
				muted = value
				lock.unlock()
			}
		default:
			break
		}
	}

	private func play(gen: Int, pcm: Data) {
		let frames = AVAudioFrameCount(pcm.count / MemoryLayout<Int16>.size)
		guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: frames), let target = buffer.floatChannelData?[0] else {
			return
		}
		buffer.frameLength = frames
		pcm.withUnsafeBytes { raw in
			let samples = raw.bindMemory(to: Int16.self)
			for index in 0..<Int(frames) {
				target[index] = Float(Int16(littleEndian: samples[index])) / 32_768
			}
		}
		lock.lock()
		guard gen >= generation else {
			lock.unlock()
			return
		}
		generation = gen
		queued += 1
		let current = epoch
		lock.unlock()
		// Between a device change and the rebuild the engine is stopped, and AVAudioPlayerNode raises an exception
		// (which Swift cannot catch) when asked to play then. That chunk is dropped and reported as played.
		guard engine.isRunning else {
			finished(gen: gen, epoch: current)
			return
		}
		player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
			self?.finished(gen: gen, epoch: current)
		}
		if !player.isPlaying {
			player.play()
		}
	}

	private func finished(gen: Int, epoch scheduled: Int) {
		lock.lock()
		let current = scheduled == epoch
		if current {
			queued = max(0, queued - 1)
		}
		let nowIdle = current && queued == 0
		lock.unlock()
		guard current else {
			return
		}
		output.send(["type": "played", "gen": gen])
		if nowIdle {
			output.send(["type": "idle"])
		}
	}

	/// Barge-in: drop the rest of the reply at once. Completion callbacks of the dropped chunks still fire; they carry
	/// an older epoch and are ignored. Para Code owns the numbering: gen is the next reply's number.
	private func stop(gen: Int?) {
		lock.lock()
		let next = gen ?? generation + 1
		let wasPlaying = queued > 0
		if next > generation {
			generation = next
		}
		epoch += 1
		queued = 0
		lock.unlock()
		player.stop()
		if engine.isRunning {
			player.play()
		}
		if wasPlaying {
			output.send(["type": "idle"])
		}
	}
}

enum ParadisVoiceIoFailure: Error {
	case noInput(String)
	case engine(String)

	var code: String {
		switch self {
		case .noInput: "noInput"
		case .engine: "engine"
		}
	}

	var message: String {
		switch self {
		case .noInput(let message), .engine(let message): message
		}
	}
}
