import {api, esc, modal, notice, q} from "./ui.js";

const local = location.protocol === "http:" && ["127.0.0.1", "localhost"].includes(location.hostname);

export async function connections() {
  let status, comparison, sharingUnavailable = false;
  const compare = async (action, session) => (await api("sharing/comparison",
    action ? "POST" : "GET", action ? {action, session} : undefined)).json();
  if (local) {
    const response = await fetch("/api/v1/sharing").catch(() => null);
    if (response?.ok) {
      status = await response.json();
      if (status.listening) comparison = await compare();
    } else sharingUnavailable = !response || response.status >= 500;
  }
  const advanced = local ? `<details><summary>SSH and agent access</summary>
    <p>Forward the studio port from another computer.</p>
    <pre>ssh -NT -L 127.0.0.1:${Number(location.port)}:127.0.0.1:${Number(location.port)} user@linux-host</pre>
    <p>For the MCP bridge, set <code>LAB_STUDIO_PORT=${Number(location.port)}</code>.</p></details>` : "";
  function show(invite) {
    const devices = status?.devices ?? [];
    const networks = Object.entries(status?.networks ?? {});
    const selector = networks.length > 1 && !status.enabled ? `<label>Network <select id="share-network">${networks.map(([key,ip]) =>
      `<option value="${esc(key)}">${esc(key)} · ${esc(ip)}</option>`).join("")}</select></label>` : "";
    const pairing = comparison && ["waiting", "compare", "approved"].includes(comparison.state);
    const compareBox = pairing ? `<div class="nearby-compare" role="status">
      ${comparison.state === "waiting" ? `<strong>Waiting for a device</strong>
        <p>On your Mac, open Nearby Studios and select ${esc(status.name)}.</p>` :
        `<strong>${esc(comparison.device_name)}</strong>
        <output aria-label="Pairing code" class="nearby-code">${esc(comparison.code)}</output>
        <p>${comparison.state === "approved" ? "Waiting for confirmation on the other device." : "Check that both devices show these five digits."}</p>`}
      <div class="nearby-actions">${comparison.state === "compare" ? '<button class="primary" id="share-approve">Codes match</button>' : ""}
      <button class="secondary" id="share-cancel">Cancel</button></div></div>` : "";
    modal("Studio connections", `<div class="dialog-body connections-body nearby-sharing">
      ${sharingUnavailable ? '<p role="status">Host sharing details are unavailable.</p>' : ""}
      ${status ? `<section><h3>Share Studio</h3>${selector}
        <label class="toggle"><input id="share-enabled" type="checkbox" ${status.enabled ? "checked" : ""}> Allow nearby devices</label>
        ${status.message ? `<p role="status">${esc(status.message)}</p>` : ""}
        ${status.listening && !pairing && !invite ? '<button class="secondary" id="share-pair">Pair a device</button>' : ""}
        ${compareBox}
        ${status.listening && !invite && (!pairing || comparison.state === "waiting") ? '<button class="text-btn" id="share-invite">Use QR code or invite link</button>' : ""}
        ${invite ? `<div class="nearby-invite">${invite.qr ? `<img alt="Pairing QR code" width="240" height="240" src="${esc(invite.qr)}">` : ""}
          <p>Scan on iPhone or paste the invite in Nearby Studios on Mac. Expires at ${esc(new Date(invite.expires_at).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"}))}.</p>
          <input readonly aria-label="Pairing invite" id="share-uri" value="${esc(invite.invite)}">
          <button class="secondary" id="share-copy">Copy invite</button></div>` : ""}</section>
        ${devices.length ? `<section><h3>Paired devices</h3>${devices.map(d => `<div class="nearby-device"><span>${esc(d.name)}</span>
          <button class="text-btn" data-revoke="${esc(d.id)}" aria-label="Revoke ${esc(d.name)}">Revoke</button></div>`).join("")}</section>` : ""}` : ""}
      <section><h3>Studio address</h3><code>${esc(location.origin)}</code></section>${advanced}</div>`);
    const handle = (el, action, event="onclick") => {
      if (!el) return;
      el[event] = async () => {
        el.disabled = true;
        try { await action(); } catch (err) { notice(err.message); show(invite); }
        finally { el.disabled = false; }
      };
    };
    if (invite) {
      const field = q("#share-uri");
      const watching = () => field.isConnected && q("#dialog").open;
      const check = async () => {
        if (!watching()) return;
        try {
          const { pending } = await (await api("sharing/invites/" + invite.reference)).json();
          if (!pending) {
            const next = await (await api("sharing")).json();
            if (watching()) {
              status = next;
              show();
            }
            return;
          }
        } catch { /* Retry while the pairing dialog is open. */ }
        if (watching()) setTimeout(check, 2000);
      };
      setTimeout(check, 2000);
    }
    const cancelPair = async () => {
      if (pairing) comparison = await compare("cancel", comparison.session);
    };
    if (pairing) {
      const box = q(".nearby-compare");
      const visible = () => box.isConnected && q("#dialog").open;
      const poll = async () => {
        if (!visible()) return;
        try {
          const next = await compare();
          if (!visible()) return;
          if (next.state !== comparison.state || next.session !== comparison.session) {
            comparison = next;
            if (next.state === "paired") {
              status = await (await api("sharing")).json();
              if (visible()) notice(`${next.device_name} paired.`);
            } else if (next.state === "closed") notice("Pairing ended. Start again to connect a device.");
            if (visible()) show();
            return;
          }
        } catch { /* The host may briefly disconnect. */ }
        if (visible()) setTimeout(poll, 750);
      };
      setTimeout(poll, 750);
    }
    handle(q("#share-pair"), async () => {
      comparison = await compare("open");
      show();
    });
    handle(q("#share-approve"), async () => {
      comparison = await compare("approve", comparison.session);
      show();
    });
    handle(q("#share-cancel"), async () => { await cancelPair(); show(); });
    const enabled = q("#share-enabled");
    if (status?.enabled && !status.listening) {
      const visible = () => enabled.isConnected && q("#dialog").open;
      const reconnect = async () => {
        if (!visible()) return;
        try {
          const next = await (await api("sharing")).json();
          if (!visible()) return;
          if (next.listening || !next.enabled || next.message !== status.message) {
            status = next;
            show();
            return;
          }
        } catch { /* The listener may still be starting. */ }
        if (visible()) setTimeout(reconnect, 1500);
      };
      setTimeout(reconnect, 1500);
    }
    handle(enabled, async () => {
      comparison = null;
      status = await (await api("sharing","PUT",{enabled:enabled.checked, interface:q("#share-network")?.value})).json();
      show();
    }, "onchange");
    handle(q("#share-invite"), async () => {
      await cancelPair();
      show(await (await api("sharing/invites", "POST", {})).json());
    });
    handle(q("#share-copy"), async () => {
      const input = q("#share-uri");
      input.select();
      try { await navigator.clipboard.writeText(input.value); }
      catch { if (!document.execCommand("copy")) { notice("Select and copy the invite."); return; } }
      notice("Invite copied.");
    });
    for (const btn of document.querySelectorAll("[data-revoke]")) handle(btn, async () => {
      await api("sharing/devices/" + btn.dataset.revoke,"DELETE",{});
      status = await (await api("sharing")).json();
      show();
    });
  }
  show();
}
