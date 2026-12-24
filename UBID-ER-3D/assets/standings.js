/* Use one result set for the chart overview and the paged table. */
window.createStandings = ({get, node, renderTable, renderCharts, metricNames, cutoffs}) => {
  const narrow = matchMedia("(max-width: 720px)");
  const jump = get("standings-page");
  const chosen = new Set();
  const chartLimit = 5;
  const collator = new Intl.Collator("en", {numeric: true, sensitivity: "base"});
  const metricLabel = {dice: "Dice", iou: "IoU", precision: "Precision", recall: "Recall"};
  let order = "rank";
  let all = [];
  let page = 0;
  let descending = false;
  let comparing = false;
  let mode = "segmentation";
  let visible = [];
  let plotted = [[], []];
  let rendered = false;

  function keyValue(run) {
    switch (order) {
      case "rank": return run.rank;
      case "model": return run.name;
      case "submitter": return run.submitter;
    }
    const [index, metric] = order.split("/");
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
    if (key === order) th.setAttribute("aria-sort", descending ? "descending" : "ascending");
    button.addEventListener("click", () => {
      // A third click restores the default per-track ranking.
      const firstDescending = key.includes("/");
      if (order !== key) {
        order = key;
        descending = firstDescending;
      } else if (descending === firstDescending) {
        descending = !descending;
      } else {
        order = "rank";
        descending = false;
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

  function table(canCompare) {
    columns();
    renderTable(visible, mode);
    const rows = get("leaderboard-body").rows;
    visible.forEach((run,index) => {
      if (!canCompare || run.id === "paper") return;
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
    const filtered = (comparing ? runs.filter(run => chosen.has(run.id)) : runs).sort(compare);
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
    const ranked = order === "rank";
    let capped = false;
    plotted = [0, 1].map(index => {
      const candidates = filtered.filter(run => run.entries[index]);
      if (ranked) candidates.sort((a, b) => a.entries[index].rank - b.entries[index].rank);
      capped ||= candidates.length > chartLimit;
      return [...baseline.filter(run => run.entries[index]), ...candidates.slice(0, chartLimit)];
    });
    const scope = get("leaderboard-chart-scope");
    scope.hidden = !capped && !comparing;
    scope.textContent = comparing ? "Each chart shows the selected runs that scored on that track." :
      !capped ? "" : ranked ? "Top " + chartLimit + " per track" :
      "First " + chartLimit + " per track in the selected order";
    get("standings-hint").hidden = comparing || runs.length < 2;
    get("standings-bottom").hidden = pages <= 1;
    get("standings-back").disabled = page === 0;
    get("standings-forward").disabled = page === pages - 1;
    get("standings-total").textContent = "of " + pages;
    if (jump.options.length !== pages) {
      jump.replaceChildren(...Array.from({length: pages}, (_, i) => new Option(String(i+1), String(i+1))));
    }
    jump.value = String(page + 1);
    get("standings-view").hidden = false;
    get("standings-loading").hidden = true;
    table(runs.length > 1);
    renderCharts(plotted, mode);
  }

  function toPage(next, scroll = false) {
    page = Math.max(0, next);
    render();
    if (scroll) {
      get("leaderboard-body").closest(".board-table").scrollTop = 0;
      get("results-table-title").scrollIntoView({block: "start"});
    }
  }

  function updateMode(next) {
    if (mode === next || !["instance", "segmentation"].includes(next)) return;
    mode = next;
    if (order.includes("/")) {
      order = "rank";
      descending = false;
      page = 0;
    }
    render();
  }
  document.addEventListener("leaderboard:mode", event => updateMode(event.detail));
  for (const button of document.querySelectorAll("[data-standings-mode]")) {
    button.addEventListener("click", () => updateMode(button.dataset.standingsMode));
  }
  get("standings-compare").addEventListener("click", () => {
    comparing = !comparing;
    toPage(0);
    get("results").scrollIntoView({block:"start"});
  });
  get("standings-clear").addEventListener("click", () => { chosen.clear(); comparing = false; render(); });
  get("standings-back").addEventListener("click", () => toPage(page - 1, true));
  get("standings-forward").addEventListener("click", () => toPage(page + 1, true));
  jump.addEventListener("change", () => toPage(Number(jump.value) - 1, true));
  narrow.addEventListener("change", () => toPage(0));
  return (comparisons, revealId) => {
    all = comparisons;
    rendered = true;
    for (const id of chosen) if (!all.some(run => run.id === id)) chosen.delete(id);
    if (!chosen.size) comparing = false;
    if (revealId || all.filter(row => row.id !== "paper").length < 2) {
      comparing = false;
      chosen.clear();
    }
    render(revealId);
  };
};
