/* Use one filtered result set for the chart overview and the paged table. */
window.createStandings = ({get, node, renderTable, renderCharts, metricNames, cutoffs}) => {
  const narrow = matchMedia("(max-width: 720px)");
  const search = get("standings-search");
  const track = get("standings-tracks");
  const order = get("standings-order");
  const direction = get("standings-direction");
  const jump = get("standings-page");
  const chosen = new Set();
  const chartLimit = 5;
  const collator = new Intl.Collator("en", {numeric: true, sensitivity: "base"});
  const metricLabel = {dice: "Dice", iou: "IoU", precision: "Precision", recall: "Recall"};
  for (const [index, trackName] of ["2D", "3D"].entries()) {
    for (const key of ["precision", "recall", ...cutoffs]) {
      order.add(new Option(trackName + " " + (metricLabel[key] || "recall at IoU " + key), index + "/" + key));
    }
  }
  let all = [];
  let page = 0;
  let descending = false;
  let comparing = false;
  let mode = "segmentation";
  let visible = [];
  let plotted = [[], []];
  let rendered = false;

  function keyValue(run) {
    switch (order.value) {
      case "rank": return run.rank;
      case "model": return run.name;
      case "submitter": return run.submitter;
      case "date": return Math.max(...run.entries.filter(Boolean).map(row => Date.parse(row.published_at)));
    }
    const [index, metric] = order.value.split("/");
    const score = run.entries[index]?.score;
    if (!score) return null;
    if (metricNames.includes(metric)) return score[metric];
    const found = score.instance_detection?.[metric]?.found;
    return found != null && score.reference_instances ? found / score.reference_instances : null;
  }

  function compare(a, b) {
    const left = keyValue(a), right = keyValue(b);
    if ((left == null) !== (right == null)) return left == null ? 1 : -1;
    const cmp = left == null ? 0 : typeof left === "number" ? left - right : collator.compare(left, right);
    return (descending ? -cmp : cmp) || a.rank - b.rank ||
      collator.compare(a.name, b.name) || a.id.localeCompare(b.id);
  }

  function heading(key, label, full = label) {
    const th = node("th");
    th.scope = "col";
    const button = node("button", label);
    button.type = "button";
    button.dataset.key = key;
    button.setAttribute("aria-label", "Sort by " + full);
    if (key === order.value) th.setAttribute("aria-sort", descending ? "descending" : "ascending");
    button.addEventListener("click", () => {
      if (key === order.value) descending = !descending;
      else {
        order.value = key;
        descending = key.includes("/");
      }
      page = 0;
      render();
      get("standings-columns").querySelector('[data-key="' + key + '"]')?.focus({preventScroll:true});
    });
    th.append(button);
    return th;
  }

  function columns() {
    const top = node("tr"), bottom = node("tr");
    for (const [key,label] of [["model","Model"],["submitter","Submitter"]]) {
      const th = heading(key,label);
      th.rowSpan = 2;
      top.append(th);
    }
    for (const [index, name] of ["2D", "3D"].entries()) {
      const group = node("th", name + (mode === "instance" ? " matches by IoU" : " performance"));
      group.scope = "colgroup";
      group.colSpan = 4;
      top.append(group);
      const keys = mode === "instance" ? cutoffs : metricNames;
      for (const key of keys) {
        const label = metricLabel[key] || key;
        bottom.append(heading(index + "/" + key, label, name + (metricLabel[key] ? " " : " recall at IoU ") + label));
      }
    }
    get("standings-columns").replaceChildren(top, bottom);
    for (const button of document.querySelectorAll("[data-standings-mode]")) {
      button.setAttribute("aria-pressed", String(mode === button.dataset.standingsMode));
    }
  }

  function selectionState() {
    get("standings-selection").hidden = !chosen.size;
    get("standings-chosen").textContent = chosen.size + " of 5 selected";
    get("standings-compare").textContent = comparing ? "Show all runs" : "Compare selected";
    get("standings-compare").setAttribute("aria-pressed", String(comparing));
    for (const input of get("leaderboard-body").querySelectorAll(".standings-check")) {
      input.disabled = chosen.size >= 5 && !input.checked;
      input.closest("tr").classList.toggle("standings-selected", input.checked);
    }
  }

  function table() {
    columns();
    renderTable(visible, mode);
    const rows = get("leaderboard-body").rows;
    visible.forEach((run,index) => {
      if (run.id === "paper") return;
      const input = node("input");
      input.type = "checkbox";
      input.className = "standings-check";
      input.checked = chosen.has(run.id);
      input.setAttribute("aria-label", "Compare " + run.name + " by " + run.submitter);
      input.addEventListener("change", () => {
        if (input.checked) chosen.add(run.id);
        else chosen.delete(run.id);
        if (!comparing) return selectionState();
        if (!chosen.size) comparing = false;
        render();
      });
      rows[index].cells[0].prepend(input);
    });
    selectionState();
  }

  function render(revealId) {
    if (!rendered) return;
    const baseline = all.filter(item => item.id === "paper");
    const runs = all.filter(item => item.id !== "paper");
    const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const filtered = runs.filter(run => {
      if (comparing) return chosen.has(run.id);
      if (track.value === "both" && !run.entries.every(Boolean)) return false;
      if (track.value === "2d" && !run.entries[0] || track.value === "3d" && !run.entries[1]) return false;
      if (!terms.length) return true;
      const text = run.entries.filter(Boolean).flatMap(({metadata: m}) =>
        [m.model_name, m.model_version, m.display_name, m.affiliation]).join(" ").toLowerCase();
      return terms.every(term => text.includes(term));
    }).sort(compare);
    const size = narrow.matches ? 5 : 10;
    const pages = Math.max(1, Math.ceil(filtered.length / size));
    if (revealId) {
      const position = filtered.findIndex(run => run.entries.some(entry => entry?.id === revealId));
      if (position >= 0) page = Math.floor(position / size);
    }
    page = Math.min(page, pages - 1);
    const first = page * size;
    const end = Math.min(first + size, filtered.length);
    visible = [...baseline, ...filtered.slice(first, end)];
    // A run can have very different 2D and 3D ranks. Pick leaders per track
    // across the filtered set before pagination, never by the combined rank.
    const ranked = order.value === "rank";
    let capped = false;
    plotted = [0, 1].map(index => {
      const candidates = filtered.filter(run => run.entries[index]);
      if (ranked) candidates.sort((a, b) => (descending ? -1 : 1) *
        (a.entries[index].rank - b.entries[index].rank));
      capped ||= candidates.length > chartLimit;
      return [...baseline.filter(run => run.entries[index]), ...candidates.slice(0, chartLimit)];
    });
    const scope = get("leaderboard-chart-scope");
    scope.hidden = !capped && !comparing;
    scope.textContent = comparing ? "Each chart shows the selected runs that scored on that track." :
      !capped ? "" : ranked && !descending ? "Top " + chartLimit + " per track across all matching runs" :
      "First " + chartLimit + " per track in the selected order";
    const limited = terms.length || track.value !== "all";
    const count = filtered.length;
    const range = pages > 1 ? (first + 1) + "–" + end + " of " : "";
    const label = !runs.length ? "No published runs yet" : !count ? "No matching runs" :
      range + count + (comparing ? " selected" : limited ? " matching" : " published") + (count === 1 ? " run" : " runs");
    get("standings-range").textContent = label + (baseline.length ? " · Baseline pinned" : "");
    search.disabled = track.disabled = comparing;
    get("standings-tools").classList.toggle("standings-simple", runs.length < 2);
    get("standings-hint").hidden = !count || comparing || runs.length < 2;
    get("standings-reset").hidden = !limited || comparing;
    get("standings-pages").hidden = get("standings-bottom").hidden = pages <= 1;
    get("standings-prev").disabled = get("standings-back").disabled = page === 0;
    get("standings-next").disabled = get("standings-forward").disabled = page === pages - 1;
    get("standings-total").textContent = "of " + pages;
    get("standings-page-note").textContent = "Page " + (page + 1) + " of " + pages;
    if (jump.options.length !== pages) {
      jump.replaceChildren(...Array.from({length: pages}, (_, i) => new Option(String(i+1), String(i+1))));
    }
    jump.value = String(page + 1);
    direction.textContent = descending ? "↓" : "↑";
    direction.title = (descending ? "Descending" : "Ascending") + " · Reverse order";
    direction.setAttribute("aria-label", direction.title);
    get("standings-view").hidden = false;
    get("standings-loading").hidden = true;
    table();
    renderCharts(plotted, mode);
  }

  function toPage(next, scroll = false) {
    page = Math.max(0, next);
    render();
    if (scroll) get("standings-pages").scrollIntoView({block: "center"});
  }

  function updateMode(next) {
    if (mode === next || !["instance", "segmentation"].includes(next)) return;
    mode = next;
    if (rendered) {
      table();
      renderCharts(plotted, mode);
    }
  }
  document.addEventListener("leaderboard:mode", event => updateMode(event.detail));
  for (const button of document.querySelectorAll("[data-standings-mode]")) {
    button.addEventListener("click", () => {
      const top = button.getBoundingClientRect().top;
      document.dispatchEvent(new CustomEvent("leaderboard:mode", {detail:button.dataset.standingsMode}));
      const shift = button.getBoundingClientRect().top - top;
      if (shift) window.scrollBy({top:shift, behavior:"instant"});
    });
  }
  search.addEventListener("input", () => toPage(0));
  track.addEventListener("change", () => toPage(0));
  order.addEventListener("change", () => {
    descending = order.value === "date" || order.value.includes("/");
    toPage(0);
  });
  direction.addEventListener("click", () => { descending = !descending; toPage(0); });
  get("standings-reset").addEventListener("click", () => { search.value = ""; track.value = "all"; toPage(0); });
  get("standings-compare").addEventListener("click", () => {
    comparing = !comparing;
    if (!comparing) { search.value = ""; track.value = "all"; }
    toPage(0, false);
    get("standings-range").scrollIntoView({block:"start"});
  });
  get("standings-clear").addEventListener("click", () => { chosen.clear(); comparing = false; render(); });
  get("standings-prev").addEventListener("click", () => toPage(page - 1));
  get("standings-next").addEventListener("click", () => toPage(page + 1));
  get("standings-back").addEventListener("click", () => toPage(page - 1, true));
  get("standings-forward").addEventListener("click", () => toPage(page + 1, true));
  jump.addEventListener("change", () => toPage(Number(jump.value) - 1));
  narrow.addEventListener("change", () => toPage(0));
  return (comparisons, revealId) => {
    all = comparisons;
    rendered = true;
    for (const id of chosen) if (!all.some(run => run.id === id)) chosen.delete(id);
    if (!chosen.size) comparing = false;
    if (revealId || all.filter(row => row.id !== "paper").length < 2) {
      track.value = "all";
      search.value = "";
      comparing = false;
      chosen.clear();
    }
    render(revealId);
  };
};
