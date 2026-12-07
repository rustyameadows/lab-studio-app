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
        controller.add(context.coordinator, contentWorld: .page, name: "studioSlicer")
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
        window.labStudioSetAvailability = (online, active, studioID) => {
          window.labStudioHostAvailable = online;
          expectedStudioID = studioID;
          const root = document.documentElement;
          const paused = !online || !active;
          if (!root || paused === root.inert) return;
          if (paused) studioFocusBeforePause = document.activeElement;
          // A modal dialog can escape the inertness of its document root.
          for (const dialog of document.querySelectorAll("dialog")) dialog.inert = paused;
          root.inert = paused;
          if (!paused) {
            if (studioFocusBeforePause?.isConnected) studioFocusBeforePause.focus({preventScroll: true});
            studioFocusBeforePause = null;
          }
        };
        const studioFetch = window.fetch;
        window.fetch = function(input, init) {
          const address = new URL(input instanceof Request ? input.url : input, location.href);
          if (address.origin !== location.origin || !address.pathname.startsWith("/api/v1/"))
            return studioFetch.call(window, input, init);
          if (window.labStudioHostAvailable === false) {
            return Promise.resolve(new Response(JSON.stringify({error: "Reconnect to continue."}), {
              status: 503, headers: {"Content-Type": "application/json"}
            }));
          }
          const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
          const route = address.pathname;
          const localSlicer = route === "\(StudioLocalSlicer.Route.slicer.rawValue)" ||
            (route === "\(StudioLocalSlicer.Route.design.rawValue)" && method === "POST");
          if (!localSlicer) {
            if (method === "GET") return studioFetch.call(window, input, init);
            const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
            if (expectedStudioID) headers.set("X-Lab-Studio-ID", expectedStudioID);
            return studioFetch.call(window, input, {...init, headers, redirect: "error"});
          }
          return webkit.messageHandlers.studioSlicer.postMessage({method, route, fields: init?.body ?? ""})
            .then(reply => new Response(JSON.stringify(reply.body), {
              status: reply.status, headers: {"Content-Type": "application/json"}
            }));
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
        return web
    }

    func updateNSView(_ web: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.onRoute = onRoute
        coordinator.demo = demo
        if coordinator.online != online || coordinator.active != active || coordinator.studioID != studioID {
            coordinator.online = online
            coordinator.active = active
            coordinator.studioID = studioID
            coordinator.setAvailability(in: web)
        }
        let newRequest = navigationRequestID != nil && coordinator.navigationRequestID != navigationRequestID
        guard active, online, coordinator.route != route || coordinator.origin != origin || newRequest else { return }
        coordinator.route = route
        coordinator.origin = origin
        coordinator.navigationRequestID = navigationRequestID
        guard var url = URLComponents(url: origin, resolvingAgainstBaseURL: false) else { return }
        url.fragment = route
        if let url = url.url { web.load(URLRequest(url: url)) }
    }

    private static func stringLiteral(_ value: String?) -> String {
        guard let value, let data = try? JSONEncoder().encode(value) else { return "null" }
        return String(decoding: data, as: UTF8.self)
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
        var route: String?
        var origin: URL
        var onRoute: (String) -> Void
        var demo: Bool
        var online = true
        var active = true
        var studioID: String?
        var navigationRequestID: UUID?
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
            guard message.frameInfo.isMainFrame, let url = message.frameInfo.request.url, belongsToStudio(url),
                  let request = message.body as? [String: Any], let method = request["method"] as? String,
                  let path = request["route"] as? String, let route = StudioLocalSlicer.Route(rawValue: path) else {
                replyHandler(nil, "The slicer request did not come from Lab Studio.")
                return
            }
            guard online, active else {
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
            let api = StudioAPI(origin: origin).pinned(to: expectedStudio)
            Task {
                do {
                    let name = try await StudioLocalSlicer.open(api: api, route: route, request: fields) {
                        self.online && self.active && !self.demo && self.origin == api.origin && self.studioID == expectedStudio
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

        func setAvailability(in web: WKWebView) {
            web.evaluateJavaScript("window.labStudioSetAvailability?.(\(online ? "true" : "false"), \(active ? "true" : "false"), \(StudioWebWorkspace.stringLiteral(studioID)));")
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            setAvailability(in: webView)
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
