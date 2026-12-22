/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'node:fs/promises';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { overrideDevToolsGlobals, UniverseManager, } from './devtools/DevtoolsUtils.js';
import { HeapSnapshotManager } from './HeapSnapshotManager.js';
import { McpPage } from './McpPage.js';
import { NetworkCollector, ConsoleCollector, } from './PageCollector.js';
// PARA-PATCH (Para Code): see waitForTextOnPage below.
import { paraCodeWithAccessibilityTree } from '../../paradis/paradisAccessibilityRelease.js';
import { ServiceWorkerConsoleCollector } from './ServiceWorkerCollector.js';
import { Locator, PredefinedNetworkConditions, } from './third_party/index.js';
import { listPages } from './tools/pages.js';
import { CLOSE_PAGE_ERROR } from './tools/ToolDefinition.js';
import { getTempFilePath, resolveCanonicalPath } from './utils/files.js';
import { getNetworkMultiplierFromString } from './WaitForHelper.js';
const DEFAULT_TIMEOUT = 5_000;
const NAVIGATION_TIMEOUT = 10_000;
export class McpContext {
    browser;
    logger;
    // Maps LLM-provided isolatedContext name → Puppeteer BrowserContext.
    #isolatedContexts = new Map();
    // Auto-generated name counter for when no name is provided.
    #nextIsolatedContextId = 1;
    #pages = [];
    #extensionServiceWorkers = [];
    #mcpPages = new Map();
    #selectedPage;
    #networkCollector;
    #consoleCollector;
    #devtoolsUniverseManager;
    #serviceWorkerConsoleCollector;
    #isRunningTrace = false;
    #screenRecorderData = null;
    #nextPageId = 1;
    #extensionPages = new WeakMap();
    #extensionServiceWorkerMap = new WeakMap();
    #nextExtensionServiceWorkerId = 1;
    #traceResults = [];
    #locatorClass;
    #options;
    #heapSnapshotManager = new HeapSnapshotManager();
    #roots = undefined;
    constructor(browser, logger, options, locatorClass) {
        overrideDevToolsGlobals({
            loadResource: (url) => {
                return this.loadResource(url);
            },
        });
        this.browser = browser;
        this.logger = logger;
        this.#locatorClass = locatorClass;
        this.#options = options;
        this.#networkCollector = new NetworkCollector(this.browser);
        this.#consoleCollector = new ConsoleCollector(this.browser, collect => {
            return {
                console: event => {
                    collect(event);
                },
                uncaughtError: event => {
                    collect(event);
                },
                devtoolsAggregatedIssue: event => {
                    collect(event);
                },
            };
        });
        this.#serviceWorkerConsoleCollector = new ServiceWorkerConsoleCollector(this.browser);
        this.#devtoolsUniverseManager = new UniverseManager(this.browser);
    }
    async #init() {
        const pages = await this.createPagesSnapshot();
        const workers = await this.createExtensionServiceWorkersSnapshot();
        await this.#networkCollector.init(pages);
        await this.#consoleCollector.init(pages);
        await this.#devtoolsUniverseManager.init(pages);
        await this.#serviceWorkerConsoleCollector.init(workers);
    }
    dispose() {
        this.#networkCollector.dispose();
        this.#consoleCollector.dispose();
        this.#devtoolsUniverseManager.dispose();
        this.#serviceWorkerConsoleCollector.dispose();
        for (const mcpPage of this.#mcpPages.values()) {
            mcpPage.dispose();
        }
        this.#mcpPages.clear();
        // Isolated contexts are intentionally not closed here.
        // Either the entire browser will be closed or we disconnect
        // without destroying browser state.
        this.#isolatedContexts.clear();
    }
    static async from(browser, logger, opts, 
    /* Let tests use unbundled Locator class to avoid overly strict checks within puppeteer that fail when mixing bundled and unbundled class instances */
    locatorClass = Locator) {
        const context = new McpContext(browser, logger, opts, locatorClass);
        await context.#init();
        return context;
    }
    roots() {
        if (this.#roots === undefined) {
            return undefined;
        }
        return [
            ...this.#roots,
            {
                uri: pathToFileURL(os.tmpdir()).href,
                name: 'temp',
            },
        ];
    }
    setRoots(roots) {
        this.#roots = roots;
    }
    async validatePath(filePath) {
        if (filePath === undefined) {
            return;
        }
        const roots = this.roots();
        if (roots === undefined) {
            return;
        }
        let canonicalPath;
        try {
            canonicalPath = await resolveCanonicalPath(filePath);
        }
        catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            console.error(`[MCP Context] Error resolving real path for ${filePath}: ${errMsg}`);
            throw new Error(`Access denied: Cannot resolve base path for ${filePath}.`);
        }
        let allowed = false;
        for (const root of roots) {
            try {
                const rootPathUri = root.uri;
                const rootPath = path.resolve(fileURLToPath(rootPathUri));
                const canonicalRoot = await fsPromises.realpath(rootPath);
                if (canonicalPath === canonicalRoot ||
                    canonicalPath.startsWith(canonicalRoot + path.sep)) {
                    allowed = true;
                    break;
                }
            }
            catch (rootErr) {
                const errMsg = rootErr instanceof Error ? rootErr.message : String(rootErr);
                console.warn(`[MCP Context] Could not resolve configured root ${root.uri}: ${errMsg}`);
                // Skip this root if it cannot be resolved.
            }
        }
        if (!allowed) {
            throw new Error(`Access denied: path ${filePath} (canonical: ${canonicalPath}) is not within any of the configured workspace roots.`);
        }
    }
    async ensureExtension(filePath, extension) {
        const resolvedPath = path.resolve(filePath);
        // PARA-PATCH (Para Code): keep a path that already ends with the wanted extension. path.extname() only
        // sees the last part (".gz" of "trace.json.gz"), so the upstream code saved "trace.json.json.gz".
        if (resolvedPath.toLowerCase().endsWith(extension.toLowerCase())) {
            await this.validatePath(resolvedPath);
            return resolvedPath;
        }
        const currentExtension = path.extname(resolvedPath);
        const outputPath = `${resolvedPath.slice(0, resolvedPath.length - currentExtension.length)}${extension}`;
        await this.validatePath(outputPath);
        return outputPath;
    }
    resolveCdpRequestId(page, cdpRequestId) {
        if (!cdpRequestId) {
            this.logger?.('no network request');
            return;
        }
        const request = this.#networkCollector.find(page.pptrPage, request => {
            // @ts-expect-error id is internal.
            return request.id === cdpRequestId;
        });
        if (!request) {
            this.logger?.('no network request for ' + cdpRequestId);
            return;
        }
        return this.#networkCollector.getIdForResource(request);
    }
    getNetworkRequests(page, includePreservedRequests) {
        return this.#networkCollector.getData(page.pptrPage, includePreservedRequests);
    }
    getConsoleData(page, includePreservedMessages) {
        return this.#consoleCollector.getData(page.pptrPage, includePreservedMessages);
    }
    getDevToolsUniverse(page) {
        return this.#devtoolsUniverseManager.get(page.pptrPage);
    }
    getConsoleMessageStableId(message) {
        return this.#consoleCollector.getIdForResource(message);
    }
    getConsoleMessageById(page, id) {
        return this.#consoleCollector.getById(page.pptrPage, id);
    }
    async newPage(background, isolatedContextName) {
        let page;
        if (isolatedContextName !== undefined) {
            let ctx = this.#isolatedContexts.get(isolatedContextName);
            if (!ctx) {
                ctx = await this.browser.createBrowserContext();
                this.#isolatedContexts.set(isolatedContextName, ctx);
            }
            page = await ctx.newPage();
        }
        else {
            page = await this.browser.newPage({ background });
        }
        await this.createPagesSnapshot();
        this.selectPage(this.#getMcpPage(page));
        this.#networkCollector.addPage(page);
        this.#consoleCollector.addPage(page);
        return this.#getMcpPage(page);
    }
    async closePage(pageId) {
        if (this.#pages.length === 1) {
            throw new Error(CLOSE_PAGE_ERROR);
        }
        const page = this.getPageById(pageId);
        if (page) {
            page.dispose();
            this.#mcpPages.delete(page.pptrPage);
        }
        await page.pptrPage.close({ runBeforeUnload: false });
    }
    getNetworkRequestById(page, reqid) {
        return this.#networkCollector.getById(page.pptrPage, reqid);
    }
    async restoreEmulation(page) {
        const currentSetting = page.emulationSettings;
        await this.emulate(currentSetting, page.pptrPage);
    }
    get #hasNetworkBlockOrAllowlist() {
        return !!(this.#options.allowList || this.#options.blocklist);
    }
    async emulate(options, targetPage) {
        const page = targetPage ?? this.getSelectedPptrPage();
        const mcpPage = this.#getMcpPage(page);
        const newSettings = { ...mcpPage.emulationSettings };
        // Skip network emulation if blocklist/allowlist is configured, as it conflicts with blocking rules in Puppeteer.
        if (this.#hasNetworkBlockOrAllowlist) {
            if (options.networkConditions !== undefined) {
                throw new Error('Network throttling is not supported when network blocking (allowlist/blocklist) is configured.');
            }
        }
        else if (!options.networkConditions) {
            await page.emulateNetworkConditions(null);
            delete newSettings.networkConditions;
        }
        else if (options.networkConditions === 'Offline') {
            await page.emulateNetworkConditions({
                offline: true,
                download: 0,
                upload: 0,
                latency: 0,
            });
            newSettings.networkConditions = 'Offline';
        }
        else if (options.networkConditions in PredefinedNetworkConditions) {
            const networkCondition = PredefinedNetworkConditions[options.networkConditions];
            await page.emulateNetworkConditions(networkCondition);
            newSettings.networkConditions = options.networkConditions;
        }
        const secondarySession = this.getDevToolsUniverse(mcpPage)?.session;
        if (!options.cpuThrottlingRate) {
            await page.emulateCPUThrottling(1);
            if (secondarySession) {
                await secondarySession.send('Emulation.setCPUThrottlingRate', {
                    rate: 1,
                });
            }
            delete newSettings.cpuThrottlingRate;
        }
        else {
            await page.emulateCPUThrottling(options.cpuThrottlingRate);
            if (secondarySession) {
                await secondarySession.send('Emulation.setCPUThrottlingRate', {
                    rate: options.cpuThrottlingRate,
                });
            }
            newSettings.cpuThrottlingRate = options.cpuThrottlingRate;
        }
        if (!options.geolocation) {
            await page.setGeolocation({ latitude: 0, longitude: 0 });
            delete newSettings.geolocation;
        }
        else {
            await page.setGeolocation(options.geolocation);
            newSettings.geolocation = options.geolocation;
        }
        if (!options.userAgent) {
            await page.setUserAgent({ userAgent: undefined });
            delete newSettings.userAgent;
        }
        else {
            await page.setUserAgent({ userAgent: options.userAgent });
            newSettings.userAgent = options.userAgent;
        }
        if (!options.colorScheme || options.colorScheme === 'auto') {
            await page.emulateMediaFeatures([
                { name: 'prefers-color-scheme', value: '' },
            ]);
            delete newSettings.colorScheme;
        }
        else {
            await page.emulateMediaFeatures([
                { name: 'prefers-color-scheme', value: options.colorScheme },
            ]);
            newSettings.colorScheme = options.colorScheme;
        }
        if (!options.viewport) {
            delete newSettings.viewport;
        }
        else {
            const defaults = {
                deviceScaleFactor: 1,
                isMobile: false,
                hasTouch: false,
                isLandscape: false,
            };
            newSettings.viewport = { ...defaults, ...options.viewport };
        }
        if (options.extraHttpHeaders !== undefined) {
            await page.setExtraHTTPHeaders(options.extraHttpHeaders);
            newSettings.extraHttpHeaders = options.extraHttpHeaders;
            if (Object.keys(options.extraHttpHeaders).length === 0) {
                delete newSettings.extraHttpHeaders;
            }
        }
        mcpPage.emulationSettings = Object.keys(newSettings).length
            ? newSettings
            : {};
        this.#updateSelectedPageTimeouts();
        // This should happen after updating the page timeouts.
        // Setting the viewport can trigger a reload which we don't want to timeout.
        await page.setViewport(newSettings.viewport ?? null);
    }
    setIsRunningPerformanceTrace(x) {
        this.#isRunningTrace = x;
    }
    isRunningPerformanceTrace() {
        return this.#isRunningTrace;
    }
    getScreenRecorder() {
        return this.#screenRecorderData;
    }
    setScreenRecorder(data) {
        this.#screenRecorderData = data;
    }
    isCruxEnabled() {
        return this.#options.performanceCrux;
    }
    getSelectedPptrPage() {
        const page = this.#selectedPage;
        if (!page) {
            throw new Error('No page selected');
        }
        if (page.pptrPage.isClosed()) {
            throw new Error(`The selected page has been closed. Call ${listPages().name} to see open pages.`);
        }
        return page.pptrPage;
    }
    getSelectedMcpPage() {
        const page = this.getSelectedPptrPage();
        return this.#getMcpPage(page);
    }
    getPageById(pageId) {
        const page = this.#mcpPages.values().find(mcpPage => mcpPage.id === pageId);
        if (!page) {
            throw new Error('No page found');
        }
        return page;
    }
    getPageId(page) {
        return this.#mcpPages.get(page)?.id;
    }
    #getMcpPage(page) {
        const mcpPage = this.#mcpPages.get(page);
        if (!mcpPage) {
            throw new Error('No McpPage found for the given page.');
        }
        return mcpPage;
    }
    #getSelectedMcpPage() {
        return this.#getMcpPage(this.getSelectedPptrPage());
    }
    isPageSelected(page) {
        return this.#selectedPage?.pptrPage === page;
    }
    selectPage(newPage) {
        this.#selectedPage = newPage;
        this.#updateSelectedPageTimeouts();
    }
    #updateSelectedPageTimeouts() {
        const page = this.#getSelectedMcpPage();
        // For waiters 5sec timeout should be sufficient.
        // Increased in case we throttle the CPU
        const cpuMultiplier = page.cpuThrottlingRate;
        page.pptrPage.setDefaultTimeout(DEFAULT_TIMEOUT * cpuMultiplier);
        // 10sec should be enough for the load event to be emitted during
        // navigations.
        // Increased in case we throttle the network requests or the CPU
        const networkMultiplier = getNetworkMultiplierFromString(page.networkConditions);
        page.pptrPage.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT * networkMultiplier * cpuMultiplier);
    }
    // Linear scan over per-page snapshots. The page count is small (typically
    // 2-10) so a reverse index isn't worthwhile given the uid-reuse lifecycle
    // complexity it would introduce.
    getAXNodeByUid(uid) {
        for (const mcpPage of this.#mcpPages.values()) {
            const node = mcpPage.textSnapshot?.idToNode.get(uid);
            if (node) {
                return node;
            }
        }
        return undefined;
    }
    /**
     * Creates a snapshot of the extension service workers.
     */
    async createExtensionServiceWorkersSnapshot() {
        const allTargets = await this.browser.targets();
        const serviceWorkers = allTargets.filter(target => {
            return (target.type() === 'service_worker' &&
                target.url().includes('chrome-extension://'));
        });
        for (const serviceWorker of serviceWorkers) {
            if (!this.#extensionServiceWorkerMap.has(serviceWorker)) {
                this.#extensionServiceWorkerMap.set(serviceWorker, 'sw-' + this.#nextExtensionServiceWorkerId++);
            }
        }
        this.#extensionServiceWorkers = serviceWorkers.map(serviceWorker => {
            return {
                target: serviceWorker,
                id: this.#extensionServiceWorkerMap.get(serviceWorker),
                url: serviceWorker.url(),
            };
        });
        return this.#extensionServiceWorkers;
    }
    getServiceWorkerConsoleData(extensionId) {
        return this.#serviceWorkerConsoleCollector.getData(extensionId);
    }
    async createPagesSnapshot() {
        const { pages: allPages, isolatedContextNames } = await this.#getAllPages();
        for (const page of allPages) {
            let mcpPage = this.#mcpPages.get(page);
            if (!mcpPage) {
                mcpPage = new McpPage(page, this.#nextPageId++);
                this.#mcpPages.set(page, mcpPage);
                // We emulate a focused page for all pages to support multi-agent workflows.
                void page.emulateFocusedPage(true).catch(error => {
                    this.logger?.('Error turning on focused page emulation', error);
                });
            }
            mcpPage.isolatedContextName = isolatedContextNames.get(page);
        }
        // Prune orphaned #mcpPages entries (pages that no longer exist).
        const currentPages = new Set(allPages);
        for (const [page, mcpPage] of this.#mcpPages) {
            if (!currentPages.has(page)) {
                mcpPage.dispose();
                this.#mcpPages.delete(page);
            }
        }
        this.#pages = allPages.filter(page => {
            return (this.#options.experimentalDevToolsDebugging ||
                !page.url().startsWith('devtools://'));
        });
        if ((!this.#selectedPage ||
            this.#pages.indexOf(this.#selectedPage.pptrPage) === -1) &&
            this.#pages[0]) {
            this.selectPage(this.#getMcpPage(this.#pages[0]));
        }
        await this.detectOpenDevToolsWindows();
        return this.#pages;
    }
    async #getAllPages() {
        const defaultCtx = this.browser.defaultBrowserContext();
        const allPages = await this.browser.pages(this.#options.experimentalIncludeAllPages);
        const allTargets = this.browser.targets();
        const extensionTargets = allTargets.filter(target => {
            return (target.url().startsWith('chrome-extension://') &&
                target.type() === 'page');
        });
        for (const target of extensionTargets) {
            // Right now target.page() returns null for popup and side panel pages.
            let page = await target.page();
            if (!page) {
                // We need to cache pages instances for targets because target.asPage()
                // returns a new page instance every time.
                page = this.#extensionPages.get(target) ?? null;
                if (!page) {
                    try {
                        page = await target.asPage();
                        this.#extensionPages.set(target, page);
                    }
                    catch (e) {
                        this.logger?.('Failed to get page for extension target', e);
                    }
                }
            }
            if (page && !allPages.includes(page)) {
                allPages.push(page);
            }
        }
        // Build a reverse lookup from BrowserContext instance → name.
        const contextToName = new Map();
        for (const [name, ctx] of this.#isolatedContexts) {
            contextToName.set(ctx, name);
        }
        // Auto-discover BrowserContexts not in our mapping (e.g., externally
        // created incognito contexts) and assign generated names.
        const knownContexts = new Set(this.#isolatedContexts.values());
        for (const ctx of this.browser.browserContexts()) {
            if (ctx !== defaultCtx && !ctx.closed && !knownContexts.has(ctx)) {
                const name = `isolated-context-${this.#nextIsolatedContextId++}`;
                this.#isolatedContexts.set(name, ctx);
                contextToName.set(ctx, name);
            }
        }
        // Map each page to its isolated context name (if any).
        const isolatedContextNames = new Map();
        for (const page of allPages) {
            const ctx = page.browserContext();
            const name = contextToName.get(ctx);
            if (name) {
                isolatedContextNames.set(page, name);
            }
        }
        return { pages: allPages, isolatedContextNames };
    }
    async detectOpenDevToolsWindows() {
        this.logger?.('Detecting open DevTools windows');
        const { pages } = await this.#getAllPages();
        await Promise.all(pages.map(async (page) => {
            const mcpPage = this.#mcpPages.get(page);
            if (!mcpPage) {
                return;
            }
            // Prior to Chrome 144.0.7559.59, the command fails,
            // Some Electron apps still use older version
            // Fall back to not exposing DevTools at all.
            try {
                // PARA-PATCH (Para Code): give up after a few seconds. On a page whose renderer is busy or frozen the
                // query got no reply until puppeteer's 180 s protocol timeout, and every tool that lists the pages
                // (handle_dialog, list_pages, ...) waited for it (q.html Q461 2). Not answering counts as no DevTools.
                // See NOTES.md "vendored chrome-devtools-mcp への変更".
                let paraCodeTimer;
                const paraCodeHasDevTools = await Promise.race([
                    page.hasDevTools(),
                    new Promise(resolve => { paraCodeTimer = setTimeout(() => resolve(false), 3000); }),
                ]).finally(() => clearTimeout(paraCodeTimer));
                if (paraCodeHasDevTools) {
                    mcpPage.devToolsPage = await page.openDevTools();
                }
                else {
                    mcpPage.devToolsPage = undefined;
                }
            }
            catch {
                mcpPage.devToolsPage = undefined;
            }
        }));
    }
    getExtensionServiceWorkers() {
        return this.#extensionServiceWorkers;
    }
    getExtensionServiceWorkerId(extensionServiceWorker) {
        return this.#extensionServiceWorkerMap.get(extensionServiceWorker.target);
    }
    getPages() {
        return this.#pages;
    }
    getIsolatedContextName(page) {
        return this.#mcpPages.get(page)?.isolatedContextName;
    }
    async saveTemporaryFile(data, filename) {
        const filepath = await getTempFilePath(filename);
        await this.validatePath(filepath);
        try {
            await fs.writeFile(filepath, data);
        }
        catch (err) {
            throw new Error('Could not save a file', { cause: err });
        }
        return { filepath };
    }
    async saveFile(data, clientProvidedFilePath, extension) {
        const filePath = await this.ensureExtension(clientProvidedFilePath, extension);
        try {
            await fs.mkdir(path.dirname(filePath), { recursive: true });
            await fs.writeFile(filePath, data);
            return { filename: filePath };
        }
        catch (err) {
            this.logger?.(err);
            throw new Error('Could not save a file', { cause: err });
        }
    }
    storeTraceRecording(result) {
        // Clear the trace results because we only consume the latest trace currently.
        this.#traceResults = [];
        this.#traceResults.push(result);
    }
    recordedTraces() {
        return this.#traceResults;
    }
    getNetworkRequestStableId(request) {
        return this.#networkCollector.getIdForResource(request);
    }
    waitForTextOnPage(text, timeout, targetPage) {
        const page = targetPage ?? this.getSelectedPptrPage();
        const frames = page.frames();
        let locator = this.#locatorClass.race(frames.flatMap(frame => text.flatMap(value => [
            frame.locator(`aria/${value}`),
            frame.locator(`text/${value}`),
        ])));
        if (timeout) {
            locator = locator.setTimeout(timeout);
        }
        // PARA-PATCH (Para Code): stop the losing aria/text waits as soon as the race is decided.
        // Without the signal their in-page polling (Runtime.callFunctionOn with awaitPromise) kept
        // running for up to the locator timeout and held the next click behind the CDP gateway's
        // input barrier. See NOTES.md "vendored chrome-devtools-mcp への変更".
        const controller = new AbortController();
        // PARA-PATCH (Para Code): the aria/ locators read the accessibility tree; stop tracking it afterwards, as in TextSnapshot.create.
        return paraCodeWithAccessibilityTree(page, () => locator.wait({ signal: controller.signal }).finally(() => controller.abort()), { lateQueries: true });
    }
    /**
     * We need to ignore favicon request as they make our test flaky
     */
    async setUpNetworkCollectorForTesting() {
        this.#networkCollector = new NetworkCollector(this.browser, collect => {
            return {
                request: req => {
                    if (req.url().includes('favicon.ico')) {
                        return;
                    }
                    collect(req);
                },
            };
        });
        const { pages } = await this.#getAllPages();
        await this.#networkCollector.init(pages);
    }
    async installExtension(extensionPath) {
        const id = await this.browser.installExtension(extensionPath);
        return id;
    }
    async uninstallExtension(id) {
        await this.browser.uninstallExtension(id);
    }
    async triggerExtensionAction(id) {
        const extensions = await this.browser.extensions();
        const extension = extensions.get(id);
        if (!extension) {
            throw new Error(`Extension with ID ${id} not found.`);
        }
        const page = this.getSelectedPptrPage();
        await extension.triggerAction(page);
    }
    listExtensions() {
        return this.browser.extensions();
    }
    async getExtension(id) {
        const pptrExtensions = await this.browser.extensions();
        return pptrExtensions.get(id);
    }
    async getHeapSnapshotAggregates(filePath) {
        return await this.#heapSnapshotManager.getAggregates(filePath);
    }
    async getHeapSnapshotDuplicateStrings(filePath) {
        return await this.#heapSnapshotManager.getDuplicateStrings(filePath);
    }
    async getHeapSnapshotStats(filePath) {
        return await this.#heapSnapshotManager.getStats(filePath);
    }
    async getHeapSnapshotStaticData(filePath) {
        return await this.#heapSnapshotManager.getStaticData(filePath);
    }
    async getHeapSnapshotNodesById(filePath, id) {
        return await this.#heapSnapshotManager.getNodesById(filePath, id);
    }
    async getHeapSnapshotRetainers(filePath, nodeId) {
        return await this.#heapSnapshotManager.getRetainers(filePath, nodeId);
    }
    async closeHeapSnapshot(filePath) {
        return this.#heapSnapshotManager.dispose(filePath);
    }
    hasHeapSnapshots() {
        return this.#heapSnapshotManager.hasSnapshots();
    }
    async getHeapSnapshotRetainingPaths(filePath, nodeId, maxDepth, maxNodes, maxSiblings) {
        return await this.#heapSnapshotManager.getRetainingPaths(filePath, nodeId, maxDepth, maxNodes, maxSiblings);
    }
    async getHeapSnapshotDominators(filePath, nodeId) {
        return await this.#heapSnapshotManager.getDominatorsOf(filePath, nodeId);
    }
    #validateUrlNotBlocked(url) {
        if (!this.#options.blocklist) {
            return;
        }
        for (const block of this.#options.blocklist) {
            const pattern = new URLPattern(block);
            if (pattern.test(url)) {
                throw new Error(`Blocked by blocklist: ${url}`);
            }
        }
    }
    #validateUrlAllowed(url) {
        if (!this.#options.allowList) {
            return;
        }
        for (const allow of this.#options.allowList) {
            const pattern = new URLPattern(allow);
            if (pattern.test(url)) {
                return;
            }
        }
        throw new Error(`Not allowed by allowlist: ${url}`);
    }
    async loadResource(path) {
        const url = new URL(path);
        this.#validateUrlNotBlocked(url);
        switch (url.protocol) {
            case 'https:':
            case 'http:': {
                this.#validateUrlAllowed(url);
                const response = await fetch(url);
                if (!response.ok) {
                    throw new Error(`Failed to load resource: ${url}`);
                }
                return response.text();
            }
            case 'file:': {
                await this.validatePath(fileURLToPath(url));
                return await fsPromises.readFile(url, 'utf-8');
            }
            default:
                throw new Error(`Unsupported protocol for: ${url}`);
        }
    }
    async getHeapSnapshotEdges(filePath, nodeId) {
        return await this.#heapSnapshotManager.getEdges(filePath, nodeId);
    }
    async getHeapSnapshotClassDiffs(baseFilePath, currentFilePath) {
        return await this.#heapSnapshotManager.getClassDiffs(baseFilePath, currentFilePath);
    }
    async getHeapSnapshotDetailedClassDiff(baseFilePath, currentFilePath, classIndex) {
        return await this.#heapSnapshotManager.getDetailedClassDiff(baseFilePath, currentFilePath, classIndex);
    }
}
//# sourceMappingURL=McpContext.js.map