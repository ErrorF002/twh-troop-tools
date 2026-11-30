(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const state = { lib: null, activityId: null };
  const NEW_ID = "__new__";

  // ─── small helpers ─────────────────────────────────────────────────────

  function showMessage(text, kind) {
    const el = $("pk-message");
    if (!text) { el.classList.add("hidden"); return; }
    el.textContent = text;
    el.className = `co-message ${kind || ""}`;
    el.scrollIntoView({ block: "nearest" });
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
  }

  /** Tiny DOM builder: h("div", { class: "x", onclick: fn }, child, "text", ...) */
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    Object.entries(props).forEach(([k, v]) => {
      if (v === undefined || v === null || v === false) return;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    });
    children.flat().forEach((c) => { if (c !== null && c !== undefined) el.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return el;
  }

  const badge = (text) => h("span", { class: "co-badge" }, text);
  const rowsFor = (text, min = 3, max = 18) => Math.max(min, Math.min(max, String(text || "").split("\n").length + 1));

  function textarea(value, min, max) {
    const t = h("textarea", { class: "co-textarea-mono", rows: rowsFor(value, min, max) });
    t.value = value || "";
    return t;
  }

  function textInput(value) {
    const i = h("input", { type: "text" });
    i.value = value || "";
    return i;
  }

  function field(label, control, hint, span = "co-span4") {
    return h("label", { class: `co-field ${span}` },
      h("span", { class: "co-label" }, label, hint ? h("span", { class: "co-field-hint" }, ` - ${hint}`) : null),
      control);
  }

  async function change(promise, done) {
    try {
      const data = await promise;
      state.lib = data.library;
      if (data.id) state.activityId = data.id;
      renderAll();
      showMessage(done, "success");
    } catch (err) {
      showMessage(err.message, "error");
    }
  }

  // ─── base list ─────────────────────────────────────────────────────────

  function renderBase() {
    const root = $("tab-base");
    root.replaceChildren();
    Object.entries(state.lib.base).forEach(([key, b]) => {
      const ta = textarea(b.text, 4, 22);
      root.append(h("div", { class: "co-card" },
        h("h2", {}, b.title, b.customized ? badge("Customized") : null),
        h("div", { class: "co-field" }, ta),
        h("div", { class: "co-row" },
          h("button", {
            type: "button", class: "co-btn co-btn-primary",
            onclick: () => change(api("PUT", `/api/campouts/library/base/${key}`, { text: ta.value }), `Saved "${b.title}". It applies to the next packet.`),
          }, "Save"),
          b.customized ? h("button", {
            type: "button", class: "co-btn co-btn-secondary",
            onclick: () => confirm(`Put "${b.title}" back to the built-in list? Your edits to it will be lost.`)
              && change(api("DELETE", `/api/campouts/library/base/${key}`), `"${b.title}" is back to the built-in list.`),
          }, "Reset to default") : null)));
    });
  }

  // ─── activities ────────────────────────────────────────────────────────

  // [key, label, hint, kind]   kind: text | area | items
  const ACTIVITY_FIELDS = [
    ["label", "Name", "", "text"],
    ["keywords", "Also tick this when the event name contains", "words, one per line", "area"],
    ["saturday", "Saturday schedule bullets", "one per line; they go in the morning and afternoon blocks", "area"],
    ["details", "Sentences for the Details section", "one per line", "area"],
    ["outing", "Outing-specific bullets", "one per line", "area"],
    ["food", "Default food line", "used when you don't type one", "text"],
    ["section", "Own packing section (optional)", "a title like CYCLING ITEMS; blank puts the gear under CAMP OUT SPECIFIC ITEMS", "text"],
    ["items", "Gear items", "one per line; start a line with - for a sub-bullet", "items"],
    ["clothing", "Extra clothing", "added to CLOTHING", "items"],
    ["equipment", "Extra personal equipment", "added to PERSONAL EQUIPMENT & SUPPLIES", "items"],
    ["optional", "Extra optional items", "added to OPTIONAL ITEMS", "items"],
    ["remove", "Leave out these base items", "one per line", "area"],
    ["replace", "Swap base items", "one per line: old item => new item", "area"],
    ["footer", "Text at the end of the packing list", "", "area"],
  ];

  const blankActivity = () => Object.fromEntries([["id", NEW_ID], ["custom", true], ["customized", false],
    ...ACTIVITY_FIELDS.map(([k]) => [k, ""])]);

  function activityForm(a) {
    const controls = {};
    const grid = h("div", { class: "co-grid" });
    ACTIVITY_FIELDS.forEach(([key, label, hint, kind]) => {
      controls[key] = kind === "text" ? textInput(a[key]) : textarea(a[key], kind === "items" ? 4 : 2, 14);
      grid.append(field(label, controls[key], hint, kind === "text" && key !== "label" ? "co-span2" : "co-span4"));
    });
    const collect = () => Object.fromEntries(ACTIVITY_FIELDS.map(([k]) => [k, controls[k].value]));

    const isNew = a.id === NEW_ID;
    const buttons = [
      h("button", {
        type: "button", class: "co-btn co-btn-primary",
        onclick: () => (isNew
          ? change(api("POST", "/api/campouts/library/activities", collect()), "Activity created. It shows up in the Campout Packet's activity list.")
          : change(api("PUT", `/api/campouts/library/activities/${a.id}`, collect()), `Saved "${controls.label.value || a.label}". It applies to the next packet.`)),
      }, isNew ? "Create activity" : "Save"),
    ];
    if (isNew) {
      buttons.push(h("button", { type: "button", class: "co-btn co-btn-secondary", onclick: () => { state.activityId = null; renderActivities(); } }, "Cancel"));
    } else if (a.custom) {
      buttons.push(h("button", {
        type: "button", class: "co-btn co-btn-danger",
        onclick: () => confirm(`Delete the activity "${a.label}"? This can't be undone.`)
          && change(api("DELETE", `/api/campouts/library/activities/${a.id}`), `Deleted "${a.label}".`),
      }, "Delete activity"));
    } else if (a.customized) {
      buttons.push(h("button", {
        type: "button", class: "co-btn co-btn-secondary",
        onclick: () => confirm(`Put "${a.label}" back to the built-in version? Your edits to it will be lost.`)
          && change(api("DELETE", `/api/campouts/library/activities/${a.id}`), `"${a.label}" is back to the built-in version.`),
      }, "Reset to default"));
    }

    return h("div", { class: "co-card" },
      h("h2", {}, isNew ? "New activity" : a.label, a.custom && !isNew ? badge("Custom") : a.customized ? badge("Edited") : null),
      grid,
      h("div", { class: "co-row" }, ...buttons));
  }

  function renderActivities() {
    const root = $("tab-activities");
    root.replaceChildren();
    const acts = state.lib.activities;
    if (state.activityId !== NEW_ID && !acts.some((a) => a.id === state.activityId)) state.activityId = acts.length ? acts[0].id : null;

    const list = h("div", { class: "co-list" },
      ...acts.map((a) => h("button", {
        type: "button",
        class: `co-list-btn${a.id === state.activityId ? " active" : ""}`,
        onclick: () => { state.activityId = a.id; renderActivities(); },
      }, a.label, a.custom ? badge("Custom") : a.customized ? badge("Edited") : null)),
      h("button", { type: "button", class: "co-btn co-btn-secondary", onclick: () => { state.activityId = NEW_ID; renderActivities(); } }, "+ New activity"));

    const current = state.activityId === NEW_ID ? blankActivity() : acts.find((a) => a.id === state.activityId);
    root.append(h("div", { class: "co-split" }, list, current ? activityForm(current) : h("p", { class: "co-hint" }, "No activities.")));
  }

  // ─── weather rules ─────────────────────────────────────────────────────

  function renderWeather() {
    const root = $("tab-weather");
    root.replaceChildren();
    const w = state.lib.weather;

    const num = (v) => { const i = h("input", { type: "number", step: "1" }); i.value = v; return i; };
    const cold = num(w.coldBelowF), jacket = num(w.jacketBelowF), hot = num(w.hotAtLeastF);
    const jacketItem = textInput(w.jacketItem);
    const rating = h("input", { type: "checkbox" });
    rating.checked = w.sleepingBagRating;
    const coldClothing = textarea(w.coldClothing, 3, 8);
    const coldOptional = textarea(w.coldOptional, 2, 6);
    const hotOptional = textarea(w.hotOptional, 2, 6);

    const collect = () => ({
      coldBelowF: cold.value, jacketBelowF: jacket.value, hotAtLeastF: hot.value,
      jacketItem: jacketItem.value, sleepingBagRating: rating.checked,
      coldClothing: coldClothing.value, coldOptional: coldOptional.value, hotOptional: hotOptional.value,
    });

    root.append(h("div", { class: "co-card" },
      h("h2", {}, "Weather rules", w.customized ? badge("Customized") : null),
      h("p", { class: "co-hint" }, "The packing list reacts to the typical temperatures for the event dates (the average high and low over the last 10 years). If the weather lookup didn't run, the cold and hot rules are skipped and the jacket is included."),
      h("div", { class: "co-grid" },
        field("Cold: average low below (°F)", cold, "", "co-span2"),
        field("Hot: average high at or above (°F)", hot, "", "co-span2"),
        field("Jacket: average low below (°F)", jacket, "", "co-span2"),
        field("Jacket item", jacketItem, "leave blank for no jacket rule", "co-span2"),
        h("label", { class: "co-check co-span4" }, rating, "When it's cold, rewrite the sleeping bag line as \"rated for N degrees F or colder\" using the average low"),
        field("Clothing added when it's cold", coldClothing, "one per line"),
        field("Optional items added when it's cold", coldOptional, "one per line"),
        field("Optional items added when it's hot", hotOptional, "one per line")),
      h("div", { class: "co-row" },
        h("button", {
          type: "button", class: "co-btn co-btn-primary",
          onclick: () => change(api("PUT", "/api/campouts/library/weather", collect()), "Saved the weather rules. They apply to the next packet."),
        }, "Save"),
        w.customized ? h("button", {
          type: "button", class: "co-btn co-btn-secondary",
          onclick: () => confirm("Put the weather rules back to the built-in ones?")
            && change(api("DELETE", "/api/campouts/library/weather"), "The weather rules are back to the built-in ones."),
        }, "Reset to default") : null)));
  }

  // ─── tabs ──────────────────────────────────────────────────────────────

  function renderAll() {
    renderBase();
    renderActivities();
    renderWeather();
  }

  document.querySelectorAll(".co-tab").forEach((btn) => btn.addEventListener("click", () => {
    document.querySelectorAll(".co-tab").forEach((b) => b.classList.toggle("active", b === btn));
    ["base", "activities", "weather"].forEach((t) => $(`tab-${t}`).classList.toggle("hidden", t !== btn.dataset.tab));
    showMessage("");
  }));

  (async () => {
    try {
      state.lib = (await api("GET", "/api/campouts/library")).library;
      renderAll();
    } catch (err) {
      showMessage(`Couldn't load the packing lists: ${err.message}`, "error");
    }
  })();
})();
