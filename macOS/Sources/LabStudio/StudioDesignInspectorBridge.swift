import Foundation
import Observation
import WebKit

struct StudioDesignInspectorState: Decodable, Equatable {
    struct Choice: Decodable, Equatable, Identifiable {
        let id: String
        let title: String
        let group: String?
        var colors: [String]? = nil
    }

    struct Control: Decodable, Equatable, Identifiable {
        enum Kind: String, Decodable { case number, select, button, checkbox, readout, sector, part }

        let id: String
        let kind: Kind
        let label: String
        let value: String
        let options: [Choice]
        let minimum: Double?
        let maximum: Double?
        let step: Double?
        var sliderStep: Double? = nil
        let placeholder: String?
        let disabled: Bool
        let selected: Bool
        let color: String?
        var validationMessage: String? = nil
    }

    struct Section: Decodable, Equatable, Identifiable {
        let id: String
        let title: String
        let detail: String?
        let controls: [Control]
    }

    let generation: Int
    let title: String
    let detail: String
    let status: String
    let modal: Bool
    let slicing: Bool
    let sections: [Section]
    let actions: [Control]
    let toolbar: [Control]
    let canvasColor: String?
    let canvasPattern: Control?
    let canvasOrbit: String?
}

@Observable
final class StudioDesignInspectorBridge {
    static let messageName = "studioDesignInspector"
    static let world = WKContentWorld.world(name: "LabStudioDesign")
    static let defaultCanvasColor = "#f7f7f5"
    static let toolbarHeight: CGFloat = 55
    private static let canvasPreferenceKey = "labStudio.design.canvas"

    static var savedCanvas: String? { UserDefaults.standard.string(forKey: canvasPreferenceKey) }

    private struct CanvasPreferences: Encodable {
        let color: String
        let pattern: String
        let regions: Bool
        let orbit: String?
    }

    struct CanvasLayout: Equatable {
        var inset = 0
        var dark = false
        var showInspector = true
    }

    private(set) var state: StudioDesignInspectorState?
    @ObservationIgnored private weak var webView: WKWebView?
    @ObservationIgnored private var layout = CanvasLayout()

    func receive(_ value: String, from web: WKWebView) {
        if value == "null" {
            if webView === web { state = nil }
            return
        }
        guard let packet = try? JSONDecoder().decode(StudioDesignInspectorState.self, from: Data(value.utf8)) else { return }
        let attaching = state == nil || webView !== web
        webView = web
        if state != packet {
            state = packet
            saveCanvas(from: packet)
        }
        if attaching {
            setViewport(in: web)
        }
    }

    private func saveCanvas(from state: StudioDesignInspectorState) {
        guard let color = state.canvasColor, let pattern = state.canvasPattern?.value,
              let outlines = state.toolbar.first(where: { $0.id == "design-regions" }) else { return }
        let value = CanvasPreferences(color: color, pattern: pattern, regions: outlines.selected, orbit: state.canvasOrbit)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        guard let data = try? encoder.encode(value) else { return }
        let json = String(decoding: data, as: UTF8.self)
        if Self.savedCanvas != json { UserDefaults.standard.set(json, forKey: Self.canvasPreferenceKey) }
    }

    func reset() {
        state = nil
        webView = nil
    }

    func updateCanvas(_ layout: CanvasLayout) {
        guard self.layout != layout else { return }
        self.layout = layout
        if let webView { setViewport(in: webView) }
    }

    private func setViewport(in web: WKWebView) {
        web.evaluateJavaScript("window.labStudioUseNativeInspector?.(\(layout.inset), \(layout.dark), \(Self.toolbarHeight), \(layout.showInspector))",
                               in: nil, in: Self.world, completionHandler: nil)
    }

    func send(_ id: String, value: String? = nil, continuously: Bool = false) {
        guard let state, let webView, !state.modal else { return }
        webView.callAsyncJavaScript("return window.labStudioDesignCommand(id, value, generation, continuously)",
                                    arguments: ["id": id, "value": value as Any? ?? NSNull(), "generation": state.generation,
                                                "continuously": continuously],
                                    in: nil, in: Self.world, completionHandler: nil)
    }

    static let script = #"""
    (() => {
      const main = document.querySelector("#main");
      if (!main) return;

      const style = document.createElement("style");
      style.textContent = `
        body:has(.design-workspace[data-mac-inspector]) {
          --mac-design-canvas-dots: rgb(70 82 109 / 14%);
          --mac-design-canvas-center: #e7eaf0;
          --mac-design-canvas-edge: #cdd3df;
          --mac-design-ruler: #67748a;
          --mac-design-guide: #66759080;
          --mac-design-dialog-scheme: light;
          --mac-design-dialog-ink: #252934;
          --mac-design-dialog-muted: #626c7d;
          --mac-design-dialog-surface: #f8f9fb;
          --mac-design-dialog-border: #1d2f501f;
          --mac-design-dialog-control: #1d2f500c;
          --mac-design-dialog-hover: #4b79c0;
        }
        body:has(.design-workspace[data-mac-inspector][data-lab-dark]) {
          --mac-design-canvas-dots: rgb(183 194 219 / 12%);
          --mac-design-canvas-center: #343944;
          --mac-design-canvas-edge: #21242b;
          --mac-design-ruler: #b3bdce;
          --mac-design-guide: #a8b3c788;
          --mac-design-dialog-scheme: dark;
          --mac-design-dialog-ink: #f0f1f5;
          --mac-design-dialog-muted: #bbc3d2;
          --mac-design-dialog-surface: #292d36;
          --mac-design-dialog-border: #ffffff24;
          --mac-design-dialog-control: #ffffff12;
          --mac-design-dialog-hover: #8cb1ff;
        }
        #main .design-workspace[data-mac-inspector] {
          display: block;
          --mac-panel-edge: 21px;
          --mac-panel-top: calc(var(--lab-toolbar-inset, 55px) + 5px);
          --mac-design-texture: radial-gradient(circle, var(--mac-design-canvas-dots) .8px, transparent 1px) 0 0 / 22px 22px;
          background:
            var(--mac-design-texture),
            radial-gradient(ellipse at 32% 34%, var(--mac-design-canvas-center), var(--mac-design-canvas-edge) 72%);
        }
        #main .design-workspace[data-mac-inspector][data-pattern=grid] {
          --mac-design-texture:
            linear-gradient(to right, var(--mac-design-canvas-dots) 1px, transparent 1px) 0 0 / 30px 30px,
            linear-gradient(to bottom, var(--mac-design-canvas-dots) 1px, transparent 1px) 0 0 / 30px 30px;
        }
        #main .design-workspace[data-mac-inspector][data-pattern=plain] {
          --mac-design-texture: linear-gradient(transparent, transparent);
        }
        #main .design-workspace[data-mac-inspector][data-mac-canvas-color] {
          --mac-design-canvas-center: color-mix(in srgb, var(--canvas-color) 88%, white);
          --mac-design-canvas-edge: color-mix(in srgb, var(--canvas-color) 90%, black);
        }
        #main .design-workspace[data-mac-inspector][data-mac-canvas-color][data-dark] {
          --mac-design-canvas-dots: rgb(183 194 219 / 18%);
          --mac-design-ruler: #b3bdce;
          --mac-design-guide: #a8b3c788;
        }
        #main .design-workspace[data-mac-inspector][data-mac-canvas-color]:not([data-dark]) {
          --mac-design-canvas-dots: rgb(70 82 109 / 17%);
          --mac-design-ruler: #67748a;
          --mac-design-guide: #66759080;
        }
        #main .design-workspace[data-mac-inspector][data-lab-dark]:not([data-mac-canvas-color]) {
          --canvas-color: #343944 !important;
          --canvas-ink: #e8edf6;
          --grid-ink: #dae5fe36;
        }
        .design-workspace[data-mac-inspector] .design-stage {
          height: 100%; box-sizing: border-box;
          --toolbar-clearance: var(--lab-toolbar-inset, 0px);
          padding: calc(var(--toolbar-clearance) + clamp(24px, calc(5dvh - var(--toolbar-clearance) * .05), 48px))
            calc(22px + var(--lab-inspector-inset, 0px))
            clamp(30px, calc(5.5dvh - var(--toolbar-clearance) * .055), 54px) 22px;
        }
        .design-workspace[data-mac-inspector]:not([data-slice-ready]) .design-stage {
          grid-template-rows: minmax(0, 1fr) auto;
        }
        .design-workspace[data-mac-inspector] :is(.design-stage-head, #design-title, #design-measures, #design-status) { display: none; }
        .design-workspace[data-mac-inspector] .design-stage-foot {
          padding: 0 0 0 6px;
          grid-template-columns: minmax(0, 1fr) auto;
        }
        .design-workspace[data-mac-inspector] .design-camera { grid-column: 2; }
        .design-workspace[data-mac-inspector] .design-camera select { border-radius: 7px; }
        .design-workspace[data-mac-inspector][data-slice-ready] .design-stage {
          padding-top: var(--mac-panel-top);
          padding-bottom: 12px;
        }
        .design-workspace[data-mac-inspector][data-slice-ready] .slice-path-rail { grid-row: 4; }
        .design-workspace[data-mac-inspector][data-slice-ready] .design-stage-foot { grid-row: 5; }
        .design-workspace[data-mac-inspector]:not([data-slicing][data-mac-panel]) .design-panel { display: none; }
        .design-workspace[data-mac-inspector][data-slicing][data-mac-panel] .design-panel {
          position: absolute; margin: 0; height: auto;
          top: var(--mac-panel-top); bottom: var(--mac-panel-edge); right: var(--mac-panel-edge);
          width: 326px; max-height: min(654px, calc(100% - var(--mac-panel-top) - var(--mac-panel-edge)));
          border-radius: 22px; overflow: hidden;
          background: var(--mac-design-dialog-surface); color: var(--mac-design-dialog-ink);
          color-scheme: var(--mac-design-dialog-scheme);
          border-color: var(--mac-design-dialog-border); box-shadow: 0 5px 12px #0002;
        }
        .design-workspace[data-mac-inspector] .design-panel :is(#design-panel-body, .design-panel-actions, .slice-material thead th) {
          border-color: var(--mac-design-dialog-border);
        }
        .design-workspace[data-mac-inspector] .design-panel :is(.slice-estimate dt, .slice-filaments small, .slice-material thead th) {
          color: var(--mac-design-dialog-muted);
        }
        .design-workspace[data-mac-inspector] .design-panel .slice-current { color: var(--mac-design-dialog-ink); }
        .design-workspace[data-mac-inspector] .design-panel :is(button, select) {
          color: inherit; background-color: var(--mac-design-dialog-control);
          border-color: var(--mac-design-dialog-border); border-radius: 7px;
        }
        .design-workspace[data-mac-inspector] :is(.slice-transport button, .slice-transport select, .slice-views) { border-radius: 7px; }
        .design-workspace[data-mac-inspector] .slice-views { overflow: clip; }
        .design-workspace[data-mac-inspector] .slice-views input:focus-visible + span { outline-offset: -2px; }
        .design-workspace[data-mac-inspector] .slice-tools { margin-inline: 0; }
        .design-workspace[data-mac-inspector] .slice-path-rail { margin-inline: 0; }
        .design-workspace[data-mac-inspector] #design-region-menu {
          color-scheme: var(--mac-design-dialog-scheme);
          color: var(--mac-design-dialog-ink); background: var(--mac-design-dialog-surface);
          border-color: var(--mac-design-dialog-border); border-radius: 10px;
        }
        .design-workspace[data-mac-inspector] #design-region-menu button:is(:hover,:focus-visible):enabled {
          background: var(--mac-design-dialog-control); border-radius: 5px;
        }
        body:has(.design-workspace[data-mac-inspector]) > .color-options {
          color-scheme: var(--mac-design-dialog-scheme);
          color: var(--mac-design-dialog-ink); background: var(--mac-design-dialog-surface);
          border-color: var(--mac-design-dialog-border); border-radius: 10px;
        }
        body:has(.design-workspace[data-mac-inspector]) > .color-options [role=option]:is(:hover,[data-active]) {
          background: var(--mac-design-dialog-control); border-radius: 5px;
        }
        @media (max-width: 759px) {
          #main .design-workspace[data-mac-inspector] {
            --mac-panel-edge: 12px;
            --mac-panel-top: calc(var(--lab-toolbar-inset, 55px) - 1px);
            --mac-compact-slice-height: clamp(145px, 29dvh, 216px);
          }
          .design-workspace[data-mac-inspector][data-slicing][data-mac-panel] .design-panel {
            top: auto; left: var(--mac-panel-edge); width: auto; max-height: none;
            height: var(--mac-compact-slice-height);
          }
          .design-workspace[data-mac-inspector][data-slicing][data-mac-panel] .design-stage {
            padding-bottom: calc(var(--mac-compact-slice-height) + 2 * var(--mac-panel-edge));
          }
          .design-workspace[data-mac-inspector]:not([data-slicing]) .design-stage-foot {
            grid-template-columns: auto minmax(0, 1fr);
          }
          .design-workspace[data-mac-inspector]:not([data-slicing]) .design-camera {
            grid-column: 1; grid-row: 1; justify-self: start;
          }
        }
        .design-workspace[data-mac-inspector] .design-cut::before { border-color: var(--mac-design-ruler); }
        .design-workspace[data-mac-inspector] .design-cut-reference { border-color: var(--mac-design-guide); }
        body:has(.design-workspace[data-mac-inspector]) #dialog {
          color-scheme: var(--mac-design-dialog-scheme);
          color: var(--mac-design-dialog-ink); background: var(--mac-design-dialog-surface);
          border: 1px solid var(--mac-design-dialog-border); border-radius: 20px;
          box-shadow: 0 24px 64px #0005; font-family: -apple-system, BlinkMacSystemFont, sans-serif;
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog :is(.dialog-head, .dialog-foot) {
          background: var(--mac-design-dialog-surface); border-color: var(--mac-design-dialog-border);
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog .dialog-head h2 {
          font-size: 19px; letter-spacing: -.02em;
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog :is(button, .file-btn, input, select) {
          color: inherit; background: var(--mac-design-dialog-control);
          border-color: var(--mac-design-dialog-border); border-radius: 8px;
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog button.primary {
          color: white; background: #306ee8; border-color: #306ee8;
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog :is(button, .file-btn):hover {
          border-color: var(--mac-design-dialog-hover);
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog :focus-visible {
          outline: 2px solid var(--mac-design-dialog-hover);
          outline-offset: 2px;
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog :is(input:not([type=checkbox], [type=radio], [type=range]), textarea):focus {
          outline-offset: -2px;
          outline: 2px solid var(--mac-design-dialog-hover);
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog :is(.object-grid small, .repeat-number, .repeat-proof) {
          color: var(--mac-design-dialog-muted);
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog select {
          appearance: auto; background-image: none;
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog .color-options {
          background: var(--mac-design-dialog-surface); color: var(--mac-design-dialog-ink);
          border: 1px solid var(--mac-design-dialog-border); border-radius: 12px;
          box-shadow: 0 6px 24px #0003; font-family: -apple-system, BlinkMacSystemFont, sans-serif;
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog .color-options :is([data-active], [role=option]:hover) {
          background: var(--mac-design-dialog-control); border-radius: 7px;
        }
        body:has(.design-workspace[data-mac-inspector]) #dialog .color-option-group { color: var(--mac-design-dialog-muted); }
        body:has(.design-workspace[data-mac-inspector]) #dialog :is(.choice-chip, .color-options [role=option] i) {
          border-radius: 50%; border-color: var(--mac-design-dialog-border);
        }
      `;
      document.head.append(style);

      const clean = value => (value || "").replace(/\s+/g, " ").trim();
      const text = element => clean(element?.textContent);
      const labelText = element => {
        if (!element) return "";
        const label = element.cloneNode(true);
        label.querySelectorAll("input, select, output, button, svg, span").forEach(child => child.remove());
        return text(label);
      };
      const attrNumber = (node, name) => {
        const value = node.getAttribute(name);
        return value && Number.isFinite(Number(value)) ? Number(value) : null;
      };

      let shell, pane, firstField, generation = 0, scheduled = false, native = false, inset = 0, toolbarInset = 0,
          dark = false, showInspector = true, previous = "";
      let targets = new Map();
      const scoped = new MutationObserver(schedule);

      function schedule() {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => { scheduled = false; update(); });
      }

      function identify(node, fallback) {
        if (node.id) return node.id;
        if (node.dataset.region !== undefined) return "region-" + node.dataset.region;
        if (node.dataset.ink !== undefined) return "ink-" + node.dataset.ink;
        return fallback;
      }

      function control(node, fallback, labelOverride) {
        const id = identify(node, fallback);
        const isNumber = node.type === "number";
        const isSelect = node.tagName === "SELECT";
        const isCheckbox = node.type === "checkbox";
        const isButton = ["BUTTON", "A"].includes(node.tagName);
        const isPart = node.dataset.region !== undefined && !!node.closest('.region-list[aria-label="Select part"]');
        const kind = isNumber ? "number" : isSelect ? "select" : isCheckbox ? "checkbox" :
          isPart ? "part" : node.dataset.region !== undefined ? "sector" : isButton ? "button" : "readout";
        let label = labelOverride || node.getAttribute("aria-label") || labelText(node.labels?.[0] || node.closest("label"));
        if (!label || isButton && !labelOverride && !node.getAttribute("aria-label")) label = text(node);
        if (isNumber && node.parentElement?.querySelector("small")) label += " · " + text(node.parentElement.querySelector("small"));
        const slider = isNumber && node.id ? document.getElementById(`${node.id}-range`) : null;
        if (kind !== "readout") targets.set(id, node);
        const options = new Map();
        if (isSelect) for (const option of node.options) {
          if (!options.has(option.value)) options.set(option.value, {
            id: option.value, title: text(option), group: option.closest("optgroup")?.label || null,
            colors: (option.dataset.colors || "").split(/\s+/).filter(hex => /^#[a-f\d]{6}$/i.test(hex))
          });
        }
        return {
          id, kind, label,
          value: isCheckbox ? String(node.checked) : kind === "readout" ? text(node) : node.value || "",
          options: Array.from(options.values()),
          minimum: attrNumber(node, "min"), maximum: attrNumber(node, "max"), step: attrNumber(node, "step"),
          sliderStep: slider?.type === "range" ? attrNumber(slider, "step") : null,
          placeholder: node.getAttribute("placeholder"), disabled: !!node.disabled,
          selected: node.getAttribute("aria-pressed") === "true",
          validationMessage: node.validity?.customError ? node.validationMessage : null,
          color: (node.style.getPropertyValue("--chip") || node.closest(".design-color-input")?.querySelector("i")?.style.getPropertyValue("--chip") || "").trim() || null
        };
      }

      function section(node, index) {
        const heading = node.querySelector("h3");
        const loose = node.matches("button");
        const fields = loose ? [node] : node.querySelectorAll("input[type=number], input[type=checkbox], select, button, output");
        return {
          id: `${node.id || node.className || "section"}-${index}`,
          title: node.getAttribute("aria-label") || labelText(heading) || "",
          detail: text(heading?.querySelector("span")) || text(node.querySelector("p")) || null,
          controls: Array.from(fields).filter(field => !node.contains(field.closest("[hidden]")))
            .map((field, fieldIndex) => control(field, `field-${index}-${fieldIndex}`))
        };
      }

      function publish(value) {
        const encoded = JSON.stringify(value);
        if (encoded === previous) return;
        previous = encoded;
        webkit.messageHandlers.studioDesignInspector.postMessage(encoded);
      }

      function update() {
        const nextShell = main.querySelector(".design-workspace");
        const nextPane = nextShell?.querySelector("#design-inspector");
        if (shell !== nextShell || pane !== nextPane) {
          scoped.disconnect();
          shell = nextShell;
          pane = nextPane;
          const modal = document.getElementById("dialog");
          if (modal) scoped.observe(modal, {attributes: true, attributeFilter: ["open"]});
          if (pane) {
            scoped.observe(shell, {attributes: true, attributeFilter: ["data-slicing"]});
            const options = {childList: true, subtree: true, characterData: true, attributes: true,
                             attributeFilter: ["hidden", "disabled", "aria-pressed", "min", "max"]};
            for (const node of [pane, shell.querySelector(".design-panel-head"), shell.querySelector(".design-panel-actions"), shell.querySelector(".design-stage-head"),
                                shell.querySelector(".design-stage-foot"), shell.querySelector("#design-status")]) {
              if (node) scoped.observe(node, options);
            }
          }
        }
        if (!pane?.firstElementChild) {
          firstField = null;
          targets.clear();
          publish(null);
          return;
        }
        if (firstField !== pane.firstElementChild) {
          firstField = pane.firstElementChild;
          generation++;
        }
        if (native) applyAppearance();
        targets = new Map();
        const sections = Array.from(pane.children).map(section).filter(section => section.controls.length || section.detail);
        const action = (id, label) => {
          const node = shell.querySelector(id === "design-library" ? ".design-exit" : "#" + id);
          return node ? control(node, id, label) : null;
        };
        const backdrop = shell.querySelector("#canvas-color");
        if (backdrop) targets.set("canvas-color", backdrop);
        const restore = shell.querySelector("#design-show-all:not([hidden])");
        publish({
          generation, title: text(shell.querySelector("#design-title")), detail: text(shell.querySelector("#design-measures")),
          status: text(shell.querySelector("#design-status")), modal: !!document.querySelector("#dialog[open]"), sections,
          slicing: shell.hasAttribute("data-slicing"),
          actions: [action("design-save"), action("design-export")].filter(Boolean),
          canvasColor: backdrop?.value || null, canvasPattern: action("canvas-pattern", "Background pattern"),
          canvasOrbit: shell.querySelector("input[name=canvas-orbit]:checked")?.value || null,
          toolbar: [action("design-library", "Studio"), action("object-library"), action("saved-designs", "Saved Designs"),
                    action("design-undo", "Undo"),
                    action("design-redo", "Redo"), action("design-fit", "Fit View"), action("design-regions", "Region Outlines"),
                    action("design-slice", "Slice Preview"), restore && action("design-show-all", "Show All")].filter(Boolean)
        });
      }

      function applyAppearance() {
        if (!pane?.firstElementChild) return;
        shell.setAttribute("data-mac-inspector", "");
        shell.toggleAttribute("data-lab-dark", dark);
        shell.toggleAttribute("data-mac-panel", showInspector);
        const color = shell.querySelector("#canvas-color")?.value;
        shell.toggleAttribute("data-mac-canvas-color", !!color && color.toLowerCase() !== "#f7f7f5");
        shell.style.setProperty("--lab-inspector-inset", `${inset}px`);
        shell.style.setProperty("--lab-toolbar-inset", `${toolbarInset}px`);
      }

      window.labStudioUseNativeInspector = (width = 0, useDark = false, toolbar = 0, inspector = true) => {
        native = true;
        inset = Math.max(0, Number(width) || 0);
        toolbarInset = Math.max(0, Number(toolbar) || 0);
        dark = !!useDark;
        showInspector = !!inspector;
        applyAppearance();
      };

      window.labStudioDesignCommand = (id, value, expected, continuously = false) => {
        const documentAction = ["design-save", "design-export", "design-library", "object-library", "saved-designs", "design-undo", "design-redo", "design-fit",
                                "design-regions", "design-slice", "design-show-all", "canvas-color", "canvas-pattern", "canvas-orbit"].includes(id);
        if ((!documentAction && expected !== generation) || document.documentElement.inert || document.querySelector("#dialog[open]")) return false;
        if (id === "canvas-orbit") {
          const option = Array.from(shell?.querySelectorAll("input[name=canvas-orbit]") || []).find(node => node.value === value);
          if (!option || option.disabled) return false;
          option.click();
          schedule();
          return true;
        }
        const node = targets.get(id);
        if (!node?.isConnected || node.disabled) return false;
        if (value === null) node.click();
        else {
          const old = node.value;
          if (node.type === "checkbox") node.checked = value === "true";
          else {
            if (node.type === "number") node.setCustomValidity("");
            node.value = value;
            if (node.type === "number" && (!node.value || !node.checkValidity()) || node.tagName === "SELECT" && node.selectedIndex < 0) {
              node.value = old;
              return false;
            }
          }
          node.dispatchEvent(new Event("input", { bubbles: true }));
          if (!continuously && node.isConnected) node.dispatchEvent(new Event("change", { bubbles: true }));
          if (node.type === "number" && node.isConnected && node.validity.customError) {
            node.value = old;
            schedule();
            return false;
          }
        }
        schedule();
        return true;
      };

      new MutationObserver(schedule).observe(main, {childList: true});
      addEventListener("hashchange", schedule);
      update();
    })();
    """#
}
