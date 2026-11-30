(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const val = (id) => $(id).value.trim();

  const state = {
    catalog: [],
    settings: {},
    venueKey: "",
    saturdayDirty: false,
    directionsTimer: null,
    driveAuto: false,      // the drive time in the box was filled in by the estimate, not typed
    coords: null,          // { lat, lon } for the campsite, resolved from the Google Maps link
    resolvedText: "",      // the link text those coordinates came from
  };

  // ─── helpers ───────────────────────────────────────────────────────────

  function showMessage(text, kind) {
    const el = $("co-message");
    if (!text) { el.classList.add("hidden"); return; }
    el.textContent = text;
    el.className = `co-message ${kind || ""}`;
  }

  async function api(url, options) {
    const res = await fetch(url, options);
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.data = data;
      throw err;
    }
    return data;
  }

  const postJson = (url, body) => api(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const mapsLink = (lat, lon) => `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;

  function setMapNote(text, isError) {
    const el = $("map-note");
    el.textContent = text;
    el.style.color = isError ? "var(--error)" : "";
  }

  /**
   * Turn whatever is in the Google Maps link box into coordinates (the server
   * follows short maps.app.goo.gl links). Safe to call repeatedly - it does
   * nothing if the text hasn't changed since it was last resolved.
   */
  async function resolveMapField() {
    const text = val("mapLink");
    if (!text) {
      state.coords = null;
      state.resolvedText = "";
      setMapNote("Paste a Google Maps link to get directions and weather.");
      refreshDirections();
      return false;
    }
    if (text === state.resolvedText && state.coords) return true;
    setMapNote("Reading the link…");
    try {
      const d = await postJson("/api/campouts/resolve-link", { text });
      state.coords = { lat: d.lat, lon: d.lon };
      state.resolvedText = text;
      setMapNote(`Found the location (${d.lat.toFixed(4)}, ${d.lon.toFixed(4)}).`);
      refreshDirections();
      return true;
    } catch (err) {
      state.coords = null;
      state.resolvedText = "";
      setMapNote(err.message, true);
      refreshDirections();
      return false;
    }
  }

  function setCampsiteCoords(lat, lon) {
    if (lat === "" || lon === "" || lat === null || lon === null || lat === undefined) {
      state.coords = null;
      state.resolvedText = "";
      $("mapLink").value = "";
      return;
    }
    state.coords = { lat: Number(lat), lon: Number(lon) };
    state.resolvedText = mapsLink(lat, lon);
    $("mapLink").value = state.resolvedText;
    setMapNote("Filled from TroopWebHost's map pin.");
  }

  function prettyDate(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function parseTime(str) {
    const s = String(str || "").trim();
    let m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m?\.?$/i.exec(s);
    if (m) {
      let h = Number(m[1]);
      const min = m[2] ? Number(m[2]) : 0;
      if (h < 1 || h > 12 || min > 59) return null;
      if (/p/i.test(m[3])) { if (h !== 12) h += 12; } else if (h === 12) { h = 0; }
      return h * 60 + min;
    }
    m = /^(\d{1,2}):(\d{2})$/.exec(s);
    return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null;
  }

  function fmtTime(mins) {
    const t = ((Math.round(mins) % 1440) + 1440) % 1440;
    const h = Math.floor(t / 60), min = t % 60;
    return `${h % 12 || 12}:${String(min).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
  }

  // ─── activities ────────────────────────────────────────────────────────

  function renderActivities() {
    const box = $("activity-list");
    box.innerHTML = "";
    state.catalog.forEach((a) => {
      const label = document.createElement("label");
      label.className = "co-check";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = a.id;
      cb.addEventListener("change", onActivitiesChanged);
      label.append(cb, document.createTextNode(a.label));
      box.appendChild(label);
    });
  }

  const checkedActivities = () =>
    Array.from($("activity-list").querySelectorAll("input:checked")).map((cb) => cb.value);

  function setActivities(ids) {
    const set = new Set(ids);
    $("activity-list").querySelectorAll("input").forEach((cb) => { cb.checked = set.has(cb.value); });
    state.saturdayDirty = false;
    onActivitiesChanged();
  }

  function onActivitiesChanged() {
    const chosen = state.catalog.filter((a) => checkedActivities().includes(a.id));
    if (!state.saturdayDirty) {
      const items = [...new Set(chosen.flatMap((a) => a.saturday))];
      $("saturdayItems").value = items.join("\n");
    }
    const food = chosen.map((a) => a.food).find(Boolean);
    $("food").placeholder = food ? `${food} (default)` : "Patrol cooking (default)";
  }

  // ─── ETA + directions ──────────────────────────────────────────────────

  function updateEta() {
    const depart = parseTime(val("departTime"));
    const drive = Number(val("driveMinutes"));
    const eta = $("eta");
    if (depart !== null && val("driveMinutes") !== "" && Number.isFinite(drive)) {
      eta.placeholder = `auto: ${fmtTime(Math.ceil((depart + drive) / 15) * 15)}`;
    } else {
      eta.placeholder = "auto (needs the drive time)";
    }
  }

  /**
   * Fill in the drive time from the meeting place. Unless `overwrite`, a time
   * the leader typed (or one remembered for this park) is never replaced -
   * only an empty box or an earlier automatic estimate.
   */
  async function estimateDrive({ overwrite = false } = {}) {
    const note = $("eta-note");
    if (!state.coords) { if (overwrite) note.textContent = "Paste the campsite's Google Maps link first."; return; }
    if (!overwrite && val("driveMinutes") !== "" && !state.driveAuto) return;
    note.textContent = "Estimating the drive from the meeting place…";
    try {
      const d = await postJson("/api/campouts/drive-time", { lat: state.coords.lat, lon: state.coords.lon });
      $("driveMinutes").value = d.minutes;
      state.driveAuto = true;
      updateEta();
      note.textContent = `Estimated ${d.minutes} minutes (about ${d.miles} miles) from the meeting place. It doesn't include Friday traffic, so check it against the directions link and change it if you know better.`;
    } catch (err) {
      note.textContent = err.message;
    }
  }

  async function refreshDirections() {
    const link = $("directions-link");
    const c = state.coords;
    if (!c && !val("locationAddress")) { link.classList.add("hidden"); return; }
    try {
      const data = await postJson("/api/campouts/directions", {
        lat: c ? c.lat : "", lon: c ? c.lon : "", address: val("locationAddress") || val("locationName"),
      });
      if (data.url) { link.href = data.url; link.classList.remove("hidden"); }
      else { link.classList.add("hidden"); if (data.reason) $("eta-note").textContent = data.reason; }
    } catch {
      link.classList.add("hidden");
    }
  }

  function scheduleDirectionsRefresh() {
    clearTimeout(state.directionsTimer);
    state.directionsTimer = setTimeout(refreshDirections, 500);
  }

  // ─── weather ───────────────────────────────────────────────────────────

  async function fetchWeather() {
    await resolveMapField();
    const c = state.coords;
    const status = $("weather-status");
    if (!c) { status.textContent = "Paste the campsite's Google Maps link first."; return; }
    if (!val("startDate")) { status.textContent = "Enter the event dates first."; return; }
    status.textContent = "Looking up typical weather…";
    $("fetch-weather").disabled = true;
    const cityState = /,\s*([^,]+),\s*([A-Z]{2})\b/.exec(val("locationAddress"));
    try {
      const data = await postJson("/api/campouts/weather", {
        lat: c.lat, lon: c.lon,
        startDate: val("startDate"), endDate: val("endDate") || val("startDate"),
        place: cityState ? `${cityState[1]}, ${cityState[2]}` : "",
      });
      $("forecastUrl").value = data.forecastUrl || "";
      if (data.ok) {
        $("weatherText").value = data.text;
        $("weatherHighF").value = data.weather.highF;
        $("weatherLowF").value = data.weather.lowF;
        status.textContent = `Averaged over ${data.weather.years} years. Edit the text if you like.`;
      } else {
        status.textContent = `${data.error} The forecast link still works.`;
      }
    } catch (err) {
      status.textContent = err.message;
    } finally {
      $("fetch-weather").disabled = false;
    }
  }

  // ─── TroopWebHost events ───────────────────────────────────────────────

  async function loadEvents() {
    const sel = $("event-select");
    sel.disabled = true;
    sel.innerHTML = '<option value="">Loading…</option>';
    $("twh-note").textContent = "";
    try {
      const { events } = await api("/api/campouts/events");
      sel.innerHTML = "";
      const first = document.createElement("option");
      first.value = "";
      first.textContent = events.length ? "Select a campout…" : "No upcoming campouts found";
      sel.appendChild(first);
      events.forEach((e) => {
        const o = document.createElement("option");
        o.value = e.id;
        const dates = e.startISO === e.endISO ? prettyDate(e.startISO) : `${prettyDate(e.startISO)} – ${prettyDate(e.endISO)}`;
        o.textContent = `${e.name}  ·  ${dates}${e.locationName ? `  ·  ${e.locationName}` : ""}`;
        sel.appendChild(o);
      });
      sel.disabled = events.length === 0;
    } catch (err) {
      sel.innerHTML = '<option value="">Not available - enter the event below</option>';
      $("twh-note").textContent = err.data && err.data.needsLogin
        ? "Not connected to TroopWebHost. Connect from the dashboard (top right), then Reload - or just fill in the form by hand."
        : err.message;
    }
  }

  function clearPerEventFields() {
    ["campsites", "gateCode", "food", "eta", "weatherText", "forecastUrl", "weatherHighF", "weatherLowF",
     "extraOuting", "extraPacking", "removePacking"].forEach((id) => { $(id).value = ""; });
    $("burnBan").value = "unknown";
    $("weather-status").textContent = "";
  }

  async function pickEvent() {
    const id = $("event-select").value;
    if (!id) return;
    showMessage("Loading the event from TroopWebHost…");
    try {
      const data = await api(`/api/campouts/events/${encodeURIComponent(id)}`);
      const p = data.prefill;
      clearPerEventFields();
      $("eventName").value = p.eventName;
      $("startDate").value = p.startDate || "";
      $("endDate").value = p.endDate || "";
      $("returnTime").value = p.returnTime || "";
      $("musterTime").value = state.settings.musterTime || "";
      $("departTime").value = state.settings.departTime || "";
      $("dressCode").value = state.settings.dressCode || "";
      $("locationName").value = p.locationName || "";
      $("locationAddress").value = p.locationAddress || "";
      setCampsiteCoords(p.lat, p.lon);
      $("driveMinutes").value = p.driveMinutes;   // remembered for this park, if any
      state.driveAuto = false;
      $("venueWarnings").value = p.venueWarnings || "";
      $("notes").value = p.notes || "";
      state.venueKey = p.venueKey || "";
      setActivities(p.activities || []);
      updateEta();

      const link = $("directions-link");
      if (data.directionsUrl) { link.href = data.directionsUrl; link.classList.remove("hidden"); }
      else { link.classList.add("hidden"); refreshDirections(); }

      showMessage(data.locationError
        ? `Event loaded, but the location details couldn't be read (${data.locationError}). Fill in the destination by hand.`
        : `Event loaded. Fill in the campsites and drive time, then generate.${data.notesSkipped
          ? " The TroopWebHost description already holds a packet, so it wasn't copied into Notes."
          : ""}`, data.locationError ? "error" : "success");

      if (state.coords) { fetchWeather(); estimateDrive(); }
    } catch (err) {
      showMessage(err.message, "error");
    }
  }

  // ─── generate ──────────────────────────────────────────────────────────

  function gather() {
    const c = state.coords;
    return {
      eventName: val("eventName"),
      startDate: val("startDate"),
      endDate: val("endDate"),
      musterTime: val("musterTime"),
      departTime: val("departTime"),
      returnTime: val("returnTime"),
      locationName: val("locationName"),
      locationAddress: val("locationAddress"),
      lat: c ? c.lat : "",
      lon: c ? c.lon : "",
      driveMinutes: val("driveMinutes"),
      eta: val("eta"),
      campsites: val("campsites"),
      gateCode: val("gateCode"),
      burnBan: val("burnBan"),
      food: val("food"),
      dressCode: val("dressCode"),
      venueWarnings: $("venueWarnings").value,
      activities: checkedActivities(),
      saturdayItems: $("saturdayItems").value,
      weatherText: $("weatherText").value,
      forecastUrl: val("forecastUrl"),
      weatherHighF: val("weatherHighF"),
      weatherLowF: val("weatherLowF"),
      notes: $("notes").value,
      extraOuting: $("extraOuting").value,
      extraPacking: $("extraPacking").value,
      removePacking: $("removePacking").value,
      remember: $("remember").checked,
      venueKey: state.venueKey,
    };
  }

  function warn(warnings) {
    return warnings && warnings.length ? ` Heads up: ${warnings.join(" ")}` : "";
  }

  async function preview() {
    try {
      await resolveMapField();
      const data = await postJson("/api/campouts/preview", gather());
      const box = $("preview");
      // Server-escaped HTML: the TroopWebHost block, then the packing list
      // (which is only in the Word doc, so it's visually set apart).
      box.innerHTML = `${data.html}
        <hr class="co-divider">
        <p class="co-divider-note">Below: the packing list. It goes in the Word doc, not in the TroopWebHost paste.</p>
        ${data.packingHtml}`;
      box.classList.remove("hidden");
      showMessage(`Preview ready.${warn(data.warnings)}`, data.warnings.length ? "" : "success");
      return data;
    } catch (err) {
      showMessage(err.message, "error");
      return null;
    }
  }

  async function copyForTwh() {
    try {
      await resolveMapField();
      const data = await postJson("/api/campouts/preview", gather());
      let copied = false;
      if (navigator.clipboard && window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({
          "text/html": new Blob([data.html], { type: "text/html" }),
          "text/plain": new Blob([data.text], { type: "text/plain" }),
        })]);
        copied = true;
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(data.text);
        copied = true;
      }
      showMessage(copied
        ? `Copied. In TroopWebHost, open the event's Update page and paste into the description.${warn(data.warnings)}`
        : "Your browser wouldn't allow copying. Use Preview and copy from there.",
      copied ? "success" : "error");
    } catch (err) {
      showMessage(err.message, "error");
    }
  }

  async function saveToFolder() {
    if (!state.settings.saveFolder) {
      $("settings-panel").open = true;
      $("s-saveFolder").focus();
      showMessage("Choose a save folder in Campout settings first (below). Pick your Google Drive folder and it syncs to Drive.", "error");
      return;
    }
    const btn = $("btn-save");
    btn.disabled = true;
    try {
      await resolveMapField();
      const data = await postJson("/api/campouts/save", gather());
      showMessage(`Saved ${data.fileName} to ${data.folder}${data.renamed ? " (a file with that name was already there, so this one got a number and the original was left alone)" : ""}.${warn(data.warnings)}`,
        data.warnings.length ? "" : "success");
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  }

  async function downloadDocx() {
    const btn = $("btn-docx");
    btn.disabled = true;
    try {
      await resolveMapField();
      const res = await fetch("/api/campouts/docx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(gather()),
      });
      if (!res.ok) {
        let msg = `Request failed (${res.status})`;
        try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
        throw new Error(msg);
      }
      const filename = decodeURIComponent(res.headers.get("X-Packet-Filename") || "campout.docx");
      let warnings = [];
      try { warnings = JSON.parse(decodeURIComponent(res.headers.get("X-Packet-Warnings") || "[]")); } catch { /* ignore */ }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      showMessage(`Downloaded ${filename}.${warn(warnings)}`, warnings.length ? "" : "success");
    } catch (err) {
      showMessage(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  }

  // ─── settings ──────────────────────────────────────────────────────────

  const SETTING_KEYS = ["musterName", "musterShort", "chatApp", "musterMapUrl", "saveFolder",
    "musterTime", "departTime", "quietTime", "dressCode", "cancellationPolicy"];

  function updateSaveNote() {
    const folder = state.settings.saveFolder;
    $("save-note").textContent = folder
      ? `"Save to folder" writes to: ${folder}`
      : "Set a save folder in Campout settings (below) to save straight into Google Drive, or use Download.";
  }

  async function loadFolderSuggestions() {
    const box = $("s-folder-suggestions");
    box.innerHTML = "";
    try {
      const { suggestions } = await api("/api/campouts/save-folders");
      suggestions.forEach((folder) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "co-btn co-btn-secondary";
        b.textContent = `Use ${folder}`;
        b.addEventListener("click", () => { $("s-saveFolder").value = folder; });
        box.appendChild(b);
      });
      if (!suggestions.length) {
        $("s-folder-note").textContent += " (No Google Drive folder was found on this computer. Is Google Drive for desktop running? You can also type any folder path.)";
      }
    } catch { /* suggestions are optional */ }
  }

  function describeMusterPoint() {
    const s = state.settings;
    if (s.musterLat !== "" && s.musterLon !== "" && s.musterLat !== undefined) {
      return `Saved location: ${Number(s.musterLat).toFixed(4)}, ${Number(s.musterLon).toFixed(4)}. Used for the directions link.`;
    }
    return "No location saved yet. In Google Maps, use Share, then Copy link for the meeting place.";
  }

  function fillSettings() {
    SETTING_KEYS.forEach((k) => { $(`s-${k}`).value = state.settings[k] || ""; });
    $("s-map-note").textContent = describeMusterPoint();
    updateSaveNote();
  }

  function applyDefaultsToEmptyFields() {
    if (!val("musterTime")) $("musterTime").value = state.settings.musterTime || "";
    if (!val("departTime")) $("departTime").value = state.settings.departTime || "";
    if (!val("dressCode")) $("dressCode").value = state.settings.dressCode || "";
  }

  async function saveSettings() {
    const status = $("settings-status");
    const before = state.settings;
    const campout = {};
    SETTING_KEYS.forEach((k) => { campout[k] = $(`s-${k}`).value; });

    // The meeting place is saved as the pasted link plus the coordinates read
    // from it. Cleared link = cleared location; an untouched legacy location
    // (saved without a link) is left alone.
    const link = campout.musterMapUrl.trim();
    if (link) {
      status.textContent = "Reading the meeting place link…";
      try {
        const d = await postJson("/api/campouts/resolve-link", { text: link });
        campout.musterLat = String(d.lat);
        campout.musterLon = String(d.lon);
      } catch (err) {
        status.textContent = `Meeting place link: ${err.message}`;
        return;
      }
    } else if (before.musterMapUrl) {
      campout.musterLat = "";
      campout.musterLon = "";
    }

    try {
      const data = await postJson("/api/settings", { campout });
      state.settings = data.settings.campout;
      // Carry new defaults into fields the user hasn't customized.
      [["musterTime", "musterTime"], ["departTime", "departTime"], ["dressCode", "dressCode"]].forEach(([field, key]) => {
        if (val(field) === (before[key] || "")) $(field).value = state.settings[key] || "";
      });
      $("s-map-note").textContent = describeMusterPoint();
      updateSaveNote();
      status.textContent = "Saved.";
      refreshDirections();
    } catch (err) {
      status.textContent = err.message;
    }
  }

  // ─── init ──────────────────────────────────────────────────────────────

  async function init() {
    let status;
    try {
      status = await api("/api/campouts/status");
    } catch (err) {
      showMessage(`Couldn't load the page's settings: ${err.message}`, "error");
      return;
    }
    state.catalog = status.activities;
    state.settings = status.settings;
    renderActivities();
    fillSettings();
    loadFolderSuggestions();
    applyDefaultsToEmptyFields();
    setActivities(["work-on-requirements"]);
    updateEta();

    if (!state.settings.musterName || !status.hasMusterPoint) {
      $("settings-panel").open = true;
      showMessage("First, fill in Campout settings at the bottom: your meeting place and its coordinates. They're saved on this computer.");
    }

    if (status.twhConnected) {
      loadEvents();
    } else {
      $("event-select").innerHTML = '<option value="">Not connected to TroopWebHost</option>';
      $("twh-note").textContent = "Connect from the dashboard (top right), then Reload - or just fill in the form by hand.";
    }
  }

  $("reload-events").addEventListener("click", loadEvents);
  $("event-select").addEventListener("change", pickEvent);
  $("fetch-weather").addEventListener("click", fetchWeather);
  $("btn-preview").addEventListener("click", preview);
  $("btn-copy").addEventListener("click", copyForTwh);
  $("btn-docx").addEventListener("click", downloadDocx);
  $("btn-save").addEventListener("click", saveToFolder);
  $("btn-save-settings").addEventListener("click", saveSettings);
  $("saturdayItems").addEventListener("input", () => { state.saturdayDirty = true; });
  // A park typed in by hand: pick up its remembered drive time and warnings.
  $("locationName").addEventListener("change", async () => {
    if (state.venueKey || !val("locationName")) return;
    try {
      const v = await api(`/api/campouts/venue?name=${encodeURIComponent(val("locationName"))}`);
      if (v.driveMinutes !== null && val("driveMinutes") === "") { $("driveMinutes").value = v.driveMinutes; updateEta(); }
      if (v.warnings.length && val("venueWarnings") === "") $("venueWarnings").value = v.warnings.join("\n");
    } catch { /* optional convenience */ }
  });
  $("departTime").addEventListener("input", updateEta);
  $("driveMinutes").addEventListener("input", () => { state.driveAuto = false; updateEta(); });   // typing makes it the leader's number
  $("mapLink").addEventListener("change", async () => {
    if (!(await resolveMapField())) return;
    if ($("weatherText").value === "") fetchWeather();
    estimateDrive();          // only fills an empty box or replaces an earlier estimate
  });
  $("estimate-drive").addEventListener("click", () => estimateDrive({ overwrite: true }));
  ["locationAddress", "locationName"].forEach((id) => $(id).addEventListener("input", scheduleDirectionsRefresh));

  init();
})();
