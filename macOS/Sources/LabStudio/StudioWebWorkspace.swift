import AppKit
import SwiftUI
import UniformTypeIdentifiers
import WebKit

struct StudioWebWorkspace: NSViewRepresentable {
    let origin: URL
    let route: String
    var demo = false
    var online = true
    var active = true
    var studioID: String?
    var navigationRequestID: UUID?
    var nearbyAPI: StudioAPI? = nil
    var onNearbySessionFailure: (Error) -> Void = { _ in }
    let designInspector: StudioDesignInspectorBridge
    var onRoute: (String) -> Void = { _ in }

    func makeCoordinator() -> Coordinator {
        Coordinator(origin: origin, demo: demo, designInspector: designInspector, onRoute: onRoute)
    }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let controller = configuration.userContentController
        controller.add(context.coordinator, name: "studioRoute")
        controller.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "studioSlicer")
        controller.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "studioSession")
        controller.add(context.coordinator as WKScriptMessageHandler, contentWorld: StudioDesignInspectorBridge.world,
                       name: StudioDesignInspectorBridge.messageName)
        controller.addUserScript(WKUserScript(source: StudioDesignInspectorBridge.script,
            injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: StudioDesignInspectorBridge.world))
        let initialView = context.coordinator.savedLibraryView ?? ""
        let routeObserver = """
        const studioViewKey = "lab-studio.library-view";
        try { if ("\(initialView)") localStorage.setItem(studioViewKey, "\(initialView)"); } catch {}
        const rememberedCanvas = \(Self.stringLiteral(StudioDesignInspectorBridge.savedCanvas));
        try { if (rememberedCanvas && !localStorage.getItem("lab-design-canvas")) localStorage.setItem("lab-design-canvas", rememberedCanvas); } catch {}
        const reportStudioLocation = () => {
          let libraryView = null;
          try { libraryView = localStorage.getItem(studioViewKey); } catch {}
          webkit.messageHandlers.studioRoute.postMessage({path: location.hash.slice(1), libraryView});
        };
        addEventListener("hashchange", reportStudioLocation);
        addEventListener("click", () => queueMicrotask(reportStudioLocation), true);

        let studioFocusBeforePause;
        let expectedStudioID = \(Self.stringLiteral(studioID));
        let nearbySession = \(nearbyAPI == nil ? "null" : "{generation: 0, renewAt: 0}");
        window.labStudioSetAvailability = (online, active, studioID, session, sessionRecovered) => {
          window.labStudioHostAvailable = online;
          expectedStudioID = studioID;
          nearbySession = session;
          const root = document.documentElement;
          const paused = !online || !active;
          if (root && paused !== root.inert) {
            if (paused) studioFocusBeforePause = document.activeElement;
            // A modal dialog can escape the inertness of its document root.
            for (const dialog of document.querySelectorAll("dialog")) dialog.inert = paused;
            root.inert = paused;
            if (!paused) {
              if (studioFocusBeforePause?.isConnected) studioFocusBeforePause.focus({preventScroll: true});
              studioFocusBeforePause = null;
            }
          }
          // Only the Studio's connection error screen has this control. A
          // live editor remains mounted and keeps its working state.
          if (sessionRecovered && !paused) document.querySelector("#main button#retry")?.click();
        };
        const studioFetch = window.fetch;
        const interrupted = (error) => new Response(JSON.stringify({error}), {
          status: 503, headers: {"Content-Type": "application/json"}
        });
        async function refreshNearbySession(rejectedGeneration) {
          try {
            const result = await webkit.messageHandlers.studioSession.postMessage({
              generation: rejectedGeneration ?? null
            });
            if (!result || nearbySession === null) return false;
            if (result.generation >= nearbySession.generation) nearbySession = result;
            return true;
          } catch {
            return false;
          }
        }
        window.fetch = async function(input, init) {
          const address = new URL(input instanceof Request ? input.url : input, location.href);
          if (address.origin !== location.origin || !address.pathname.startsWith("/api/v1/"))
            return studioFetch.call(window, input, init);
          if (window.labStudioHostAvailable === false)
            return interrupted("Reconnect to continue.");
          if (nearbySession && Date.now() >= nearbySession.renewAt && !await refreshNearbySession())
            return interrupted("Studio is reconnecting. Try again in a moment.");

          const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
          const route = address.pathname;
          const localSlicer = route === "\(StudioLocalSlicer.Route.slicer.rawValue)" ||
            (route === "\(StudioLocalSlicer.Route.design.rawValue)" && method === "POST");
          if (localSlicer) {
            const reply = await webkit.messageHandlers.studioSlicer.postMessage({method, route, fields: init?.body ?? ""});
            return new Response(JSON.stringify(reply.body), {
              status: reply.status, headers: {"Content-Type": "application/json"}
            });
          }

          const originalSession = nearbySession;
          const send = () => {
            if (method === "GET" && !originalSession) return studioFetch.call(window, input, init);
            const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
            if (expectedStudioID) headers.set("X-Lab-Studio-ID", expectedStudioID);
            return studioFetch.call(window, input, {...init, headers, redirect: "error"});
          };
          const response = await send();
          if (!originalSession || response.status !== 401) return response;
          const detail = await response.clone().json().catch(() => null);
          if (detail?.code !== "pairing_revoked") return response;
          if (!await refreshNearbySession(originalSession.generation)) return response;
          // An interrupted mutation stays in its editor until the user submits it again.
          return method === "GET" ? send() : interrupted("Studio reconnected. Try this action again.");
        };
        """
        controller.addUserScript(WKUserScript(
            source: routeObserver, injectionTime: .atDocumentStart, forMainFrameOnly: true
        ))
        let formAppearance = """
        const style = document.createElement("style");
        style.textContent = `
          .filters select, .field select, .palette-line select {
            appearance: none;
            border-radius: 0;
            padding-right: 22px;
            background-image: url("data:image/svg+xml,%3Csvg%20viewBox='0%200%2010%206'%20xmlns='http://www.w3.org/2000/svg'%3E%3Cpath%20d='M1%201l4%204%204-4'%20fill='none'%20stroke='black'/%3E%3C/svg%3E");
            background-repeat: no-repeat;
            background-position: right 7px center;
            background-size: 9px 6px;
          }
        `;
        document.head.append(style);
        """
        controller.addUserScript(WKUserScript(
            source: formAppearance, injectionTime: .atDocumentEnd, forMainFrameOnly: true
        ))
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        context.coordinator.observeNearbyWake(in: web)
        return web
    }

    func updateNSView(_ web: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.onRoute = onRoute
        coordinator.onNearbySessionFailure = onNearbySessionFailure
        coordinator.demo = demo
        coordinator.updateConnection(origin: origin, api: nearbyAPI, online: online, active: active,
                                     studioID: studioID, in: web)
        let newRequest = navigationRequestID != nil && coordinator.navigationRequestID != navigationRequestID
        if active, online, coordinator.route != route || newRequest {
            coordinator.route = route
            coordinator.navigationRequestID = navigationRequestID
            if var url = URLComponents(url: origin, resolvingAgainstBaseURL: false) {
                url.fragment = route
                if let address = url.url { coordinator.navigate(to: address, in: web) }
            }
        }
        coordinator.maintainNearbySession(in: web)
    }

    static func dismantleNSView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.stop(in: web)
    }

    private static func stringLiteral(_ value: String?) -> String {
        guard let value, let data = try? JSONEncoder().encode(value) else { return "null" }
        return String(decoding: data, as: UTF8.self)
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
        var route: String?
        var origin: URL
        var onRoute: (String) -> Void
        var onNearbySessionFailure: (Error) -> Void = { _ in }
        var demo: Bool
        var online = true
        var active = true
        var studioID: String?
        var navigationRequestID: UUID?
        private var nearbyAPI: StudioAPI?
        private var connectionRevision = UUID()
        private var pendingNavigation: URL?
        private var cookie: HTTPCookie?
        private var cookieGeneration = 0
        private var refreshAfter: Date?
        private var scheduledRefresh: Date?
        private var cookieTask: Task<Bool, Never>?
        private var cleanupTask: Task<Void, Never>?
        private var renewTask: Task<Void, Never>?
        private var wakeObserver: (any NSObjectProtocol)?
        private var activationObserver: (any NSObjectProtocol)?
        private var triedUnauthorizedRecovery = false
        private let designInspector: StudioDesignInspectorBridge
        private let libraryViews = ["spools", "shelf", "wheel", "swatches", "colors", "list"]

        var savedLibraryView: String? {
            UserDefaults.standard.string(forKey: "studioLibraryView").flatMap {
                libraryViews.contains($0) ? $0 : nil
            }
        }

        init(origin: URL, demo: Bool, designInspector: StudioDesignInspectorBridge, onRoute: @escaping (String) -> Void) {
            self.origin = origin
            self.demo = demo
            self.designInspector = designInspector
            self.onRoute = onRoute
        }

        private var hasNearbySession: Bool {
            cookie?.expiresDate.map { $0.timeIntervalSinceNow > 0 } ?? false
        }

        private var sessionDescription: [String: Double] {
            ["generation": Double(cookieGeneration), "renewAt": (refreshAfter?.timeIntervalSince1970 ?? 0) * 1000]
        }

        func observeNearbyWake(in web: WKWebView) {
            let wake: @Sendable (Notification) -> Void = { [weak self, weak web] _ in
                Task { @MainActor in
                    guard let self, let web else { return }
                    self.maintainNearbySession(in: web)
                }
            }
            wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.didWakeNotification, object: nil, queue: .main, using: wake)
            activationObserver = NotificationCenter.default.addObserver(
                forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main, using: wake)
        }

        func updateConnection(origin: URL, api: StudioAPI?, online: Bool, active: Bool,
                              studioID: String?, in web: WKWebView) {
            let changed = self.origin != origin || !StudioAPI.sameNearbyAccess(nearbyAPI, api)
                || (nearbyAPI != nil) != (api != nil) || (api != nil && self.studioID != studioID)
            let availabilityChanged = self.online != online || self.active != active || self.studioID != studioID
            if changed {
                connectionRevision = UUID()
                route = nil
                pendingNavigation = nil
                triedUnauthorizedRecovery = false
                let wasNearby = nearbyAPI != nil
                cancelNearbyTasks(clearWebCookies: wasNearby, in: web)
                if wasNearby { web.stopLoading() }
            } else if online && !self.online {
                triedUnauthorizedRecovery = false
            }
            self.origin = origin
            self.nearbyAPI = api
            self.online = online
            self.active = active
            self.studioID = studioID
            if !active || !online { cancelScheduledRenewal() }
            if changed || availabilityChanged { setAvailability(in: web) }
        }

        func navigate(to address: URL, in web: WKWebView) {
            if nearbyAPI == nil {
                web.load(URLRequest(url: address))
            } else {
                pendingNavigation = address
                if hasNearbySession { loadPendingPage(in: web) }
            }
        }

        private func loadPendingPage(in web: WKWebView) {
            guard let address = pendingNavigation, online, active, hasNearbySession, belongsToStudio(address) else { return }
            pendingNavigation = nil
            web.load(URLRequest(url: address))
        }

        private func cancelNearbyTasks(clearWebCookies: Bool, in web: WKWebView) {
            let previousExchange = cookieTask
            previousExchange?.cancel()
            cookieTask = nil
            cancelScheduledRenewal()
            cookie = nil
            refreshAfter = nil
            guard clearWebCookies else { return }
            let previousCleanup = cleanupTask
            let store = web.configuration.websiteDataStore.httpCookieStore
            cleanupTask = Task {
                // Serialize removal with any in-flight setCookie call for the previous connection.
                _ = await previousExchange?.value
                await previousCleanup?.value
                for token in await store.allCookies() where token.name == StudioAPI.nearbyCookieName {
                    await store.deleteCookie(token)
                }
            }
        }

        func stop(in web: WKWebView) {
            connectionRevision = UUID()
            cancelNearbyTasks(clearWebCookies: nearbyAPI != nil, in: web)
            if let wakeObserver { NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver) }
            if let activationObserver { NotificationCenter.default.removeObserver(activationObserver) }
            web.stopLoading()
        }

        func maintainNearbySession(in web: WKWebView) {
            guard online, active, nearbyAPI != nil, cookieTask == nil else { return }
            // A sleeping Mac can wake after both the timer and the lease have
            // elapsed, even if the scheduled task has not resumed yet.
            if let scheduledRefresh, scheduledRefresh > .now { return }
            if let refreshAfter, refreshAfter > .now, hasNearbySession {
                scheduleNearbySession(in: web, after: refreshAfter.timeIntervalSinceNow)
            } else {
                _ = startNearbyExchange(in: web)
            }
        }

        private func startNearbyExchange(in web: WKWebView) -> Task<Bool, Never>? {
            guard online, active, let api = nearbyAPI else { return nil }
            if let cookieTask { return cookieTask }
            guard api.isNearby, api.origin == origin else {
                onNearbySessionFailure(StudioAPIError.address)
                return nil
            }
            cancelScheduledRenewal()
            let revision = connectionRevision
            let cleanup = cleanupTask
            let expectedStudio = studioID
            cookieTask = Task { [weak self, weak web] in
                await cleanup?.value
                guard let self, let web, !Task.isCancelled, connectionRevision == revision, online, active else {
                    if self?.connectionRevision == revision { self?.cookieTask = nil }
                    return false
                }
                cleanupTask = nil
                defer { if connectionRevision == revision { cookieTask = nil } }
                do {
                    let token = try await api.pinned(to: expectedStudio).nearbyWebCookie()
                    try Task.checkCancellation()
                    guard connectionRevision == revision else { return false }
                    await web.configuration.websiteDataStore.httpCookieStore.setCookie(token)
                    try Task.checkCancellation()
                    guard connectionRevision == revision else { return false }
                    cookie = token
                    cookieGeneration += 1
                    if let expires = token.expiresDate {
                        let remaining = max(0, expires.timeIntervalSinceNow)
                        let leadTime = min(5 * 60, remaining / 2)
                        refreshAfter = expires.addingTimeInterval(-leadTime)
                        scheduleNearbySession(in: web, after: max(0.1, remaining - leadTime))
                    }
                    setAvailability(in: web, sessionRecovered: true)
                    loadPendingPage(in: web)
                    return true
                } catch is CancellationError {
                    return false
                } catch {
                    guard connectionRevision == revision else { return false }
                    if case StudioAPIError.studioChanged = error {
                        onNearbySessionFailure(error)
                    } else if (error as? StudioAPIError)?.status == 401 {
                        cookie = nil
                        refreshAfter = nil
                        await clearSessionCookie(in: web)
                        if connectionRevision == revision { onNearbySessionFailure(error) }
                    } else {
                        // The native bearer connection can remain healthy during
                        // a transient WebKit exchange failure. Keep the page usable.
                        scheduleNearbySession(in: web, after: min(15, max(1, cookie?.expiresDate?.timeIntervalSinceNow ?? 5)))
                    }
                    return false
                }
            }
            return cookieTask
        }

        private func getNearbySession(rejectedGeneration: Int?, in web: WKWebView) async -> Bool {
            guard online, active, nearbyAPI != nil else { return false }
            let revision = connectionRevision
            if let rejectedGeneration {
                if rejectedGeneration != cookieGeneration, hasNearbySession { return true }
                if rejectedGeneration == cookieGeneration {
                    cookie = nil
                    refreshAfter = nil
                }
            } else if let refreshAfter, refreshAfter > .now, hasNearbySession {
                return true
            } else if let scheduledRefresh, scheduledRefresh > .now {
                return hasNearbySession
            }
            let exchanged = await startNearbyExchange(in: web)?.value ?? false
            return connectionRevision == revision && online && active && (exchanged || (rejectedGeneration == nil && hasNearbySession))
        }

        private func clearSessionCookie(in web: WKWebView) async {
            let store = web.configuration.websiteDataStore.httpCookieStore
            for token in await store.allCookies() where token.name == StudioAPI.nearbyCookieName {
                await store.deleteCookie(token)
            }
        }

        private func cancelScheduledRenewal() {
            renewTask?.cancel()
            renewTask = nil
            scheduledRefresh = nil
        }

        private func scheduleNearbySession(in web: WKWebView, after seconds: TimeInterval) {
            guard online, active else { return }
            cancelScheduledRenewal()
            scheduledRefresh = .now.addingTimeInterval(seconds)
            renewTask = Task { [weak self, weak web] in
                do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
                guard let self, let web else { return }
                scheduledRefresh = nil
                renewTask = nil
                maintainNearbySession(in: web)
            }
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame,
                  let url = message.frameInfo.request.url, belongsToStudio(url) else { return }
            if message.name == StudioDesignInspectorBridge.messageName,
               let value = message.body as? String, let web = message.webView {
                designInspector.receive(value, from: web)
                return
            }
            guard let values = message.body as? [String: Any] else { return }
            if let view = values["libraryView"] as? String, libraryViews.contains(view) {
                UserDefaults.standard.set(view, forKey: "studioLibraryView")
            }
            if let next = values["path"] as? String, StudioPage.allCases.contains(where: { $0.webRoute == next }) {
                route = next
                onRoute(next)
            }
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
            if message.name == "studioSession" {
                guard message.frameInfo.isMainFrame, let web = message.webView,
                      let url = message.frameInfo.request.url, belongsToStudio(url), nearbyAPI != nil,
                      let payload = message.body as? [String: Any] else {
                    replyHandler(nil, "The session request did not come from Lab Studio.")
                    return
                }
                let rejectedGeneration = payload["generation"] as? Int
                Task {
                    let ready = await getNearbySession(rejectedGeneration: rejectedGeneration, in: web)
                    replyHandler(ready ? sessionDescription : NSNull(), nil)
                }
                return
            }
            guard message.name == "studioSlicer", message.frameInfo.isMainFrame,
                  let url = message.frameInfo.request.url, belongsToStudio(url),
                  let request = message.body as? [String: Any], let method = request["method"] as? String,
                  let path = request["route"] as? String, let route = StudioLocalSlicer.Route(rawValue: path) else {
                replyHandler(nil, "The slicer request did not come from Lab Studio.")
                return
            }
            guard online, active, nearbyAPI == nil || hasNearbySession else {
                replyHandler(["status": 503, "body": ["error": "Reconnect to continue."]], nil)
                return
            }
            if method == "GET", route == .slicer {
                let name: Any = demo ? NSNull() : StudioLocalSlicer.name.map { $0 as Any } ?? NSNull()
                replyHandler(["status": 200, "body": ["name": name]], nil)
                return
            }
            guard method == "POST", !demo, let text = request["fields"] as? String,
                  let fields = try? JSONDecoder().decode(StudioFields.self, from: Data(text.utf8)) else {
                replyHandler(["status": 403, "body": ["error": "Download the file to open it in a slicer."]], nil)
                return
            }
            let expectedStudio = studioID
            let revision = connectionRevision
            let api = (nearbyAPI ?? StudioAPI(origin: origin)).pinned(to: expectedStudio)
            Task {
                do {
                    let name = try await StudioLocalSlicer.open(api: api, route: route, request: fields) {
                        self.online && self.active && !self.demo && self.origin == api.origin
                            && self.studioID == expectedStudio && self.connectionRevision == revision
                    }
                    replyHandler(["status": 200, "body": ["name": name]], nil)
                } catch {
                    let status = (error as? StudioAPIError)?.status ?? 0
                    replyHandler(["status": (400...599).contains(status) ? status : 400,
                                  "body": ["error": error.localizedDescription]], nil)
                }
            }
        }

        private func belongsToStudio(_ url: URL) -> Bool {
            url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
        }

        func setAvailability(in web: WKWebView, sessionRecovered: Bool = false) {
            let session = nearbyAPI.flatMap { _ in try? JSONEncoder().encode(sessionDescription) }
                .map { String(decoding: $0, as: UTF8.self) } ?? "null"
            web.evaluateJavaScript("window.labStudioSetAvailability?.(\(online), \(active), \(StudioWebWorkspace.stringLiteral(studioID)), \(session), \(sessionRecovered));")
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            triedUnauthorizedRecovery = false
            setAvailability(in: webView)
        }

        func webView(_ webView: WKWebView, respondTo challenge: URLAuthenticationChallenge) async
            -> (URLSession.AuthChallengeDisposition, URLCredential?) {
            guard let nearbyAPI else { return (.performDefaultHandling, nil) }
            guard nearbyAPI.origin == origin, let credential = nearbyAPI.nearbyCredential(for: challenge) else {
                return (.cancelAuthenticationChallenge, nil)
            }
            return (.useCredential, credential)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else { return .cancel }
            if url.scheme == "blob" && action.shouldPerformDownload { return .download }
            if belongsToStudio(url) {
                if action.shouldPerformDownload { return .download }
                if action.targetFrame == nil { webView.load(action.request); return .cancel }
                return .allow
            }
            if action.navigationType == .linkActivated && ["https", "http"].contains(url.scheme ?? "") {
                NSWorkspace.shared.open(url)
            }
            return .cancel
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
            let http = response.response as? HTTPURLResponse
            if nearbyAPI != nil {
                guard let address = response.response.url, belongsToStudio(address) else { return .cancel }
                if response.isForMainFrame, http?.statusCode == 401 {
                    cookie = nil
                    refreshAfter = nil
                    cancelScheduledRenewal()
                    if !triedUnauthorizedRecovery {
                        triedUnauthorizedRecovery = true
                        var retry = URLComponents(url: address, resolvingAgainstBaseURL: false)
                        retry?.fragment = route
                        pendingNavigation = retry?.url ?? address
                        maintainNearbySession(in: webView)
                    } else {
                        onNearbySessionFailure(StudioAPIError.http(401, "Pair this Mac with the Studio again."))
                    }
                    return .cancel
                }
            }
            let disposition = http?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
            return disposition.lowercased().hasPrefix("attachment") || !response.canShowMIMEType ? .download : .allow
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String) async -> URL? {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = suggestedFilename
            panel.canCreateDirectories = true
            return panel.runModal() == .OK ? panel.url : nil
        }

        func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
            let alert = NSAlert(error: error)
            alert.runModal()
        }

        func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                     initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
            let panel = NSOpenPanel()
            panel.canChooseDirectories = parameters.allowsDirectories
            panel.canChooseFiles = true
            panel.allowsMultipleSelection = parameters.allowsMultipleSelection
            return panel.runModal() == .OK ? panel.urls : nil
        }

        func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                     initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
            guard origin.protocol == self.origin.scheme, origin.host == self.origin.host,
                  origin.port == self.origin.port, type == .camera else { return .deny }
            return .prompt
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo) async -> Bool {
            let alert = NSAlert()
            alert.messageText = message
            alert.addButton(withTitle: "Continue")
            alert.addButton(withTitle: "Cancel")
            return alert.runModal() == .alertFirstButtonReturn
        }
    }
}
