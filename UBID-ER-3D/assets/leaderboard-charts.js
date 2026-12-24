(() => {
  const get = id => document.getElementById(id);
  const node = (tag, className, value) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value !== undefined) el.textContent = value;
    return el;
  };
  const tracks = ["2D", "3D"];
  const modelName = comparison => {
    const entry = comparison.entries[0] || comparison.entries[1];
    const version = !entry?.paper && entry?.metadata?.model_version;
    return version ? `${comparison.name} · ${version}` : comparison.name;
  };
  const metrics = new Map([
    ["dice", "Dice"], ["iou", "IoU"], ["precision", "Precision"],
    ["recall", "Recall"], ["instance", "Instance recall"]
  ]);

  window.createLeaderboardCharts = (formatPercent, cutoffs, highlightRow) => {
    const pair = get("leaderboard-chart-pair");
    const legend = get("leaderboard-chart-legend");
    const tooltip = get("leaderboard-chart-tooltip");
    const description = get("leaderboard-chart-description");
    let rows = [];
    let activeMark;
    let selected = "dice";
    let lastMetric = selected;

    function closeTooltip() {
      if (!activeMark) return;
      activeMark.classList.remove("board-mark-active");
      activeMark = undefined;
      tooltip.hidden = true;
      highlightRow(undefined);
    }

    function mark(comparison, scoreKey, detail) {
      const button = node("button", "plot-mark");
      button.type = "button";
      button.setAttribute("aria-label", `${modelName(comparison)}, ${comparison.submitter}. ${detail}`);
      const show = event => {
        activeMark?.classList.remove("board-mark-active");
        activeMark = button;
        button.classList.add("board-mark-active");
        highlightRow(comparison.id, scoreKey);
        tooltip.replaceChildren(node("strong", "", modelName(comparison)),
          node("span", "board-tooltip-author", comparison.submitter), node("span", "", detail));
        tooltip.hidden = false;
        const anchor = button.getBoundingClientRect();
        const bounds = tooltip.getBoundingClientRect();
        const x = event?.clientX ?? anchor.left + anchor.width / 2;
        const y = event?.clientY ?? anchor.bottom;
        tooltip.style.left = `${Math.max(8, Math.min(x + 12, innerWidth - bounds.width - 8))}px`;
        tooltip.style.top = `${Math.max(8, y + 14 + bounds.height <= innerHeight - 8 ? y + 14 : y - bounds.height - 12)}px`;
      };
      button.addEventListener("pointerenter", show);
      button.addEventListener("pointerleave", event => {
        if (activeMark === button && event.pointerType !== "touch" && !button.matches(":focus-visible")) closeTooltip();
      });
      button.addEventListener("focus", () => show());
      button.addEventListener("click", event => show(event.detail ? event : undefined));
      button.addEventListener("blur", () => { if (activeMark === button) closeTooltip(); });
      return button;
    }

    function missing(label) {
      const cell = node("span", "plot-missing", "—");
      cell.title = label;
      cell.setAttribute("aria-label", label);
      return cell;
    }

    function metricBar(comparison, index) {
      const value = comparison.entries[index]?.score?.[selected];
      if (!Number.isFinite(value)) return missing(`No ${tracks[index]} score`);
      const score = formatPercent(value);
      const button = mark(comparison, `${index}/${selected}`, `${tracks[index]} ${metrics.get(selected)} ${score}`);
      button.classList.add("plot-bar");
      const rail = node("span", "plot-rail");
      const fill = node("span");
      fill.style.width = `${value * 100}%`;
      rail.append(fill);
      button.append(rail, node("span", "plot-value", score));
      return button;
    }

    function recallCells(comparison, index) {
      const track = tracks[index];
      const score = comparison.entries[index]?.score;
      const total = score?.reference_instances;
      const cells = node("div", "plot-cutoffs");
      cells.append(node("strong", "plot-mobile-track", track));
      for (const cutoff of cutoffs) {
        const found = score?.instance_detection?.[cutoff]?.found;
        if (!Number.isInteger(found) || !(total > 0)) {
          cells.append(missing(`No ${track} instance score at IoU ${cutoff}`));
          continue;
        }
        const recall = found / total;
        const button = mark(comparison, `${index}/${cutoff}`,
          `${track} · IoU ${cutoff} · ${found} of ${total} matched · ${formatPercent(recall)} recall`);
        button.classList.add("plot-heat");
        button.textContent = formatPercent(recall);
        button.style.setProperty("--recall", `${recall * 100}%`);
        if (recall >= 0.68) button.classList.add("plot-heat-high");
        cells.append(button);
      }
      return cells;
    }

    function cutoffLabels() {
      const ticks = node("div", "plot-cutoffs");
      ticks.append(node("strong", "plot-mobile-track", "IoU"));
      for (const cutoff of cutoffs) ticks.append(node("span", "", cutoff));
      return ticks;
    }

    function render() {
      closeTooltip();
      const instances = selected === "instance";
      pair.classList.toggle("plot-instances", instances);
      for (const button of legend.children) {
        button.setAttribute("aria-pressed", String(button.dataset.metric === selected));
      }
      get("leaderboard-chart-title").textContent = instances ? "Instance recall by IoU cutoff" : "Segmentation performance";
      const head = node("div", "plot-line plot-head");
      head.append(node("div", "plot-model", "Model and submitter"));
      for (const track of tracks) {
        const col = node("div", "plot-heading", `${track} ${instances ? "· IoU cutoff" : metrics.get(selected)}`);
        if (instances) col.append(cutoffLabels());
        head.append(col);
      }
      if (instances) head.append(cutoffLabels());
      const content = document.createDocumentFragment();
      content.append(head);
      for (const comparison of rows) {
        const line = node("div", "plot-line plot-row");
        if (comparison.entries.some(entry => entry?.paper)) line.classList.add("plot-paper");
        const model = node("div", "plot-model");
        model.title = `${modelName(comparison)} · ${comparison.submitter}`;
        model.append(node("strong", "", modelName(comparison)), node("small", "", comparison.submitter));
        line.append(model);
        for (const index of tracks.keys()) {
          line.append(instances ? recallCells(comparison, index) : metricBar(comparison, index));
        }
        content.append(line);
      }
      pair.replaceChildren(content);
      description.hidden = false;
      description.textContent = instances ?
        "Darker cells indicate higher recall. Select a score to see how many instances matched. A dash means no result." :
        "Both tracks use a 0–100% scale. A dash means no result.";
    }

    function select(key, announce = true) {
      if (key === selected) return;
      const wasInstance = selected === "instance";
      selected = key;
      if (selected !== "instance") lastMetric = selected;
      render();
      if (announce && wasInstance !== (selected === "instance")) {
        document.dispatchEvent(new CustomEvent("leaderboard:mode", {
          detail: selected === "instance" ? "instance" : "segmentation"
        }));
      }
    }

    legend.setAttribute("role", "group");
    legend.setAttribute("aria-label", "Chart metric");
    for (const [key, label] of metrics) {
      const button = node("button", "plot-choice", label);
      button.type = "button";
      button.dataset.metric = key;
      button.setAttribute("aria-controls", pair.id);
      button.addEventListener("click", () => select(key));
      legend.append(button);
    }
    document.addEventListener("leaderboard:mode", event => {
      if (event.detail === "instance") select("instance", false);
      if (event.detail === "segmentation") select(lastMetric, false);
    });
    document.addEventListener("keydown", event => { if (event.key === "Escape") closeTooltip(); });
    document.addEventListener("pointerdown", event => {
      if (activeMark && !activeMark.contains(event.target)) closeTooltip();
    });
    window.addEventListener("resize", closeTooltip);
    window.addEventListener("scroll", closeTooltip, {passive: true});

    return comparisons => { rows = comparisons; render(); };
  };
})();
