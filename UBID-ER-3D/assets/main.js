(() => {
  "use strict";
  const config = window.PROJECT_PAGE || {};
  const one = (selector) => document.querySelector(selector);
  const all = (selector) => [...document.querySelectorAll(selector)];
  if (config.draft === false) all("[data-draft-only]").forEach(el => { el.hidden = true; });
  const heroTabs = one(".hero-tabs");
  if (heroTabs) {
    const tabs = [...heroTabs.querySelectorAll('[role="tab"]')];
    const panels = tabs.map(tab => document.getElementById(tab.getAttribute("aria-controls")));
    const select = (active) => {
      tabs.forEach((tab, index) => {
        const selected = index === active;
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
        panels[index].hidden = !selected;
      });
      document.dispatchEvent(new CustomEvent("hero:change",{detail:panels[active].id}));
    };
    const moderation = one("#moderation");
    const selectHash = (hash) => {
      const id = {"#labell3d": "hero-labell3d", "#inspection": "leaderboard", "#leaderboard-account-tools": "moderation"}[hash] || hash.slice(1);
      moderation.hidden = id !== "moderation";
      const target = document.getElementById(id);
      const index = panels.findIndex(panel => panel.contains(target));
      if (index !== -1) select(index);
      const details = target?.closest("#benchmark");
      if (details) details.open = true;
      if (id !== hash.slice(1)) target?.scrollIntoView();
    };
    const activate = (index) => {
      moderation.hidden = true;
      select(index);
      history.replaceState(null, "", `#${panels[index].id}`);
    };
    tabs.forEach((tab, index) => tab.addEventListener("click", () => activate(index)));
    heroTabs.addEventListener("keydown", event => {
      const index = tabs.indexOf(event.target);
      const move = {ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
        Home: 0, End: tabs.length - 1};
      if (!(event.key in move) || index === -1) return;
      event.preventDefault();
      activate(move[event.key]);
      tabs[move[event.key]].focus();
    });
    document.addEventListener("click", event => {
      const link = event.target.closest('a[href^="#"]');
      if (link) selectHash(link.hash);
    });
    window.addEventListener("hashchange", () => selectHash(location.hash));
    select(new URLSearchParams(location.search).has("state") ? 1 : 0);
    selectHash(location.hash);
    heroTabs.hidden = false;
  }

  const demo = one("#projection-demo");
  if (demo && location.protocol === "file:") {
    demo.querySelector("fieldset").hidden = true;
    one("#demo-status").textContent = "Open Preview.cmd in the project-page folder to load the bridge and score submissions.";
    one("#demo-local-link").hidden = false;
  } else if (demo) {
    let loading;
    const startDemo = () => {
      if (one("#hero-labell3d").hidden || loading) return;
      loading = import("./bridge-demo.js").then(module => module.start(demo)).catch(() => {
        loading = null;
        demo.querySelector("fieldset").disabled = true;
        one("#demo-status").textContent = "The bridge scene could not load. Check the connection and try again.";
        one("#demo-retry").hidden = false;
      });
    };
    one("#demo-retry").addEventListener("click", () => { one("#demo-retry").hidden = true; startDemo(); });
    document.addEventListener("hero:change",startDemo);
    startDemo();
  }

  all("[data-resource]").forEach(link => {
    const resource = config.resources?.[link.dataset.resource];
    if (!resource) return;
    let publicUrl = "";
    try {
      if (resource.url) {
        const url = new URL(resource.url, document.baseURI);
        if (["https:", "http:"].includes(url.protocol) || (location.protocol === "file:" && url.protocol === "file:")) publicUrl = url.href;
      }
    } catch { /* Keep the fallback link or leave an unreleased resource hidden. */ }
    if (publicUrl) {
      link.href = publicUrl;
      if (link.hasAttribute("data-optional-resource")) link.hidden = false;
    }
  });

  if (config.aggregateTraffic && config.benchmarkApi && location.protocol !== "file:") {
    const endpoint = config.benchmarkApi.replace(/\/+$/, "");
    const events = new Set(["dataset_click", "labell3d_click", "benchmark_zip_click"]);
    const count = event => {
      void fetch(`${endpoint}/api/v1/traffic/${event}`, {
        method: "POST", credentials: "omit", referrerPolicy: "no-referrer", keepalive: true
      }).catch(() => {});
    };
    count("page_view");
    for (const link of all("a[data-traffic]")) {
      const event = link.dataset.traffic;
      if (!events.has(event)) continue;
      link.addEventListener("click", () => count(event));
      link.addEventListener("auxclick", interaction => { if (interaction.button === 1) count(event); });
    }
  }

  const tileDialog = one("#tile-dialog");
  const tileImage = one("#tile-dialog-image");
  all("[data-tile-zoom]").forEach(button => button.addEventListener("click", () => {
    const image = button.querySelector("img");
    one("#tile-dialog-title").textContent = image.alt;
    tileImage.src = image.currentSrc;
    tileImage.alt = image.alt;
    tileDialog.showModal();
  }));
  one("#tile-dialog-close").addEventListener("click", () => tileDialog.close());

  document.documentElement.classList.add("js");
})();
