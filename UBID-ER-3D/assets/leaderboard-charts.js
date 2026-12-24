(() => {
  const get = id => document.getElementById(id);
  const node = (tag, className, value) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value !== undefined) el.textContent = value;
    return el;
  };
  const metrics = [
    ["dice", "Dice", "#00407a"], ["iou", "IoU", "#2577a5"],
    ["precision", "Precision", "#7b54a3"], ["recall", "Recall", "#a05128"]
  ];
  const seriesColors = ["#00407a", "#a05128", "#755193", "#15816e", "#a13560", "#64671d", "#2577a5", "#b3322b", "#494a91", "#337424", "#77553e"];
  const svgNS = "http://www.w3.org/2000/svg";
  const tracks = ["2D", "3D"];

  window.createLeaderboardCharts = (formatPercent, cutoffs, highlightRow) => {
    const pair = get("leaderboard-chart-pair");
    const panels = [get("leaderboard-2d-chart"), get("leaderboard-3d-chart")];
    const previous = get("leaderboard-chart-prev");
    const next = get("leaderboard-chart-next");
    const tooltip = get("leaderboard-chart-tooltip");
    const description = get("leaderboard-chart-description");
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let rows;
    const colors = new Map();
    let activeMark;
    let activeSeries;
    let instanceMode = false;
    let transition;

    function closeTooltip() {
      activeMark?.classList.remove("board-mark-active");
      activeMark = undefined;
      activeSeries?.classList.remove("board-series-active");
      activeSeries = undefined;
      tooltip.hidden = true;
      highlightRow(undefined);
    }

    function placeTooltip(event) {
      const anchor = activeMark.getBoundingClientRect();
      const bounds = tooltip.getBoundingClientRect();
      const x = event?.clientX ?? anchor.left + anchor.width / 2;
      const y = event?.clientY ?? anchor.bottom;
      tooltip.style.left = `${Math.max(8, Math.min(x + 12, innerWidth - bounds.width - 8))}px`;
      tooltip.style.top = `${Math.max(8, y + 14 + bounds.height <= innerHeight - 8 ? y + 14 : y - bounds.height - 12)}px`;
    }

    function registerMark(mark, comparison, scoreKey, detail, series) {
      mark.type = "button";
      mark.setAttribute("aria-label", `${comparison.name}, ${comparison.submitter}. ${detail}`);
      const show = (event) => {
        activeMark?.classList.remove("board-mark-active");
        activeMark = mark;
        activeSeries?.classList.remove("board-series-active");
        activeSeries = series;
        activeSeries?.classList.add("board-series-active");
        mark.classList.add("board-mark-active");
        highlightRow(comparison.id, scoreKey);
        tooltip.replaceChildren(node("strong", "", comparison.name),
          node("span", "board-tooltip-author", comparison.submitter), node("span", "", detail));
        tooltip.hidden = false;
        placeTooltip(event);
      };
      mark.addEventListener("pointerenter", show);
      mark.addEventListener("pointerleave", () => {
        if (activeMark === mark && document.activeElement !== mark) closeTooltip();
      });
      mark.addEventListener("focus", () => show());
      mark.addEventListener("click", event => show(event.detail ? event : undefined));
      mark.addEventListener("blur", () => { if (activeMark === mark) closeTooltip(); });
    }

    function chartScale() {
      const scale = node("div", "board-chart-scale");
      scale.setAttribute("aria-hidden", "true");
      scale.append(...["100%", "50%", "0%"].map(label => node("span", "", label)));
      return scale;
    }

    function legendButton(run, emphasize) {
      const label = node("button", "", run.name);
      label.type = "button";
      label.title = run.name + " · " + run.submitter;
      label.setAttribute("aria-label", "Highlight " + label.title);
      const toggle = on => {
        emphasize(on);
        highlightRow(on ? run.id : undefined);
      };
      label.addEventListener("pointerenter", () => toggle(true));
      label.addEventListener("pointerleave", () => toggle(false));
      label.addEventListener("focus", () => toggle(true));
      label.addEventListener("blur", () => toggle(false));
      label.addEventListener("click", () => label.focus({preventScroll: true}));
      return label;
    }

    function renderColumns(panel, index) {
      const track = tracks[index];
      const shell = node("div", "board-column-shell");
      const scroll = node("div", "board-column-scroll");
      scroll.setAttribute("role", "region");
      scroll.setAttribute("aria-label", `${track} metric scores by submitter`);
      const columns = node("div", "board-column-groups");
      const key = node("div", "board-series-key board-rank-key");
      const runs = rows[index];
      columns.style.setProperty("--column-groups", Math.max(1, runs.length));
      columns.classList.toggle("board-many", runs.length > 3);
      for (const comparison of runs) {
        const entry = comparison.entries[index];
        const column = node("div", "board-column-group");
        column.dataset.comparisonId = comparison.id;
        const bars = node("div", "board-bars");
        for (const [metric, label, color] of metrics) {
          const value = entry.score[metric];
          if (!Number.isFinite(value)) continue;
          const bar = node("button", "board-bar");
          bar.style.setProperty("--bar-value", `${value * 100}%`);
          bar.style.setProperty("--metric-color", color);
          registerMark(bar, comparison, `${index}/${metric}`, `${track} ${label} ${formatPercent(value)}`);
          bars.append(bar);
        }
        const caption = node("div", "board-column-caption");
        if (runs.length > 3) {
          const rank = entry.paper ? "Ref." : "#" + entry.rank;
          caption.append(node("strong", "", rank));
          const label = legendButton(comparison, on => column.classList.toggle("board-group-focus", on));
          label.prepend(node("strong", "", rank + " "));
          key.append(label);
        } else {
          caption.append(node("strong", "", comparison.name), node("span", "", comparison.submitter));
        }
        caption.title = `${comparison.submitter} · ${comparison.name}`;
        column.append(bars, caption);
        columns.append(column);
      }
      if (!runs.length) columns.append(node("p", "board-chart-empty", "No scores available."));
      scroll.append(columns);
      shell.append(chartScale(), scroll);
      panel.replaceChildren(shell);
      if (key.childElementCount) panel.append(key);
      return scroll;
    }

    function renderInstances(panel, index) {
      const shell = node("div", "board-instance-shell");
      shell.setAttribute("role", "group");
      shell.setAttribute("aria-label", `${tracks[index]} instance recall by intersection-over-union cutoff`);
      const plot = node("div", "board-instance-plot");
      const lines = document.createElementNS(svgNS, "svg");
      lines.setAttribute("viewBox", "0 0 100 100");
      lines.setAttribute("preserveAspectRatio", "none");
      lines.setAttribute("aria-hidden", "true");
      plot.append(lines);
      const key = node("div", "board-series-key");
      rows[index].forEach(comparison => {
        const score = comparison.entries[index]?.score;
        if (!score?.instance_detection || !score.reference_instances) return;
        const color = colors.get(comparison.id);
        const points = [];
        const marks = [];
        const line = document.createElementNS(svgNS, "polyline");
        for (const cutoff of cutoffs) {
          const found = score.instance_detection[cutoff]?.found;
          if (!Number.isInteger(found)) continue;
          const recall = found / score.reference_instances;
          const x = 4 + Number(cutoff) * 92;
          const y = (1 - recall) * 100;
          const point = node("button", "board-instance-point");
          point.style.left = `${x}%`;
          point.style.top = `${y}%`;
          point.style.setProperty("--series-color", color);
          registerMark(point, comparison, `${index}/${cutoff}`, `${tracks[index]} IoU ${cutoff}, ${found}/${score.reference_instances} matched, ${formatPercent(recall)} recall`, line);
          plot.append(point);
          marks.push(point);
          points.push(`${x},${y}`);
        }
        if (!points.length) return;
        line.dataset.comparisonId = comparison.id;
        line.setAttribute("points", points.join(" "));
        line.setAttribute("stroke", color);
        lines.append(line);
        const label = legendButton(comparison, on => {
          line.classList.toggle("board-series-active", on);
          marks.forEach(point => point.classList.toggle("board-mark-active", on));
          plot.classList.toggle("board-series-focus", on);
        });
        label.style.setProperty("--series-color", color);
        if (rows[index].length > 3 && comparison.id !== "paper") {
          label.prepend(node("strong", "", "#" + comparison.entries[index].rank + " "));
        }
        key.append(label);
      });
      if (!key.childElementCount) plot.append(node("p", "board-chart-empty", "No instance scores available."));
      const ticks = node("div", "board-instance-ticks");
      ticks.setAttribute("aria-hidden", "true");
      for (const cutoff of cutoffs) {
        const tick = node("span", "", cutoff);
        tick.style.left = `${4 + Number(cutoff) * 92}%`;
        ticks.append(tick);
      }
      shell.append(chartScale(), plot, ticks, node("p", "board-instance-axis", "IoU cutoff"));
      panel.replaceChildren(node("p", "board-instance-label", "Instance recall"), shell, key);
    }

    function render() {
      closeTooltip();
      const other = instanceMode ? "semantic segmentation" : "instance segmentation";
      previous.setAttribute("aria-label", "Previous chart, show " + other);
      next.setAttribute("aria-label", "Next chart, show " + other);
      const legend = get("leaderboard-chart-legend");
      legend.hidden = instanceMode;
      description.hidden = !instanceMode;
      if (instanceMode) {
        description.textContent = "Instance recall is the share of annotated instances matched at each IoU cutoff. 2D measures regions in individual images. 3D measures damage on the bridge surface.";
        colors.clear();
        // Keep a paired model the same color even when its two ranks differ.
        for (const run of rows.flat()) {
          if (!colors.has(run.id)) colors.set(run.id, seriesColors[colors.size % seriesColors.length]);
        }
        panels.forEach(renderInstances);
      } else {
        legend.replaceChildren(...metrics.map(([, label, color]) => {
          const item = node("span", "", label);
          item.style.setProperty("--metric-color", color);
          return item;
        }));
        panels.map(renderColumns).forEach(scroll => scroll.addEventListener("scroll", closeTooltip));
      }
    }

    // The arrows and both sets of mode buttons share one state in standings.js.
    function toggle() {
      document.dispatchEvent(new CustomEvent("leaderboard:mode", {
        detail: instanceMode ? "segmentation" : "instance"
      }));
    }
    previous.addEventListener("click", toggle);
    next.addEventListener("click", toggle);
    document.addEventListener("keydown", event => { if (event.key === "Escape" && !tooltip.hidden) closeTooltip(); });
    window.addEventListener("scroll", () => {
      if (!activeMark) return;
      const bounds = activeMark.getBoundingClientRect();
      if (document.activeElement === activeMark && bounds.bottom >= 0 && bounds.top <= innerHeight) placeTooltip();
      else closeTooltip();
    }, {passive: true});
    window.addEventListener("resize", closeTooltip, {passive: true});
    return (comparisons, mode) => {
      const changed = instanceMode !== (mode === "instance");
      // Paging the table leaves the chart overview intact.
      if (rows && !changed && comparisons.every((track, i) => track.length === rows[i].length &&
        track.every((run, j) => run === rows[i][j]))) {
        closeTooltip();
        return;
      }
      instanceMode = mode === "instance";
      rows = comparisons;
      render();
      if (changed && !reducedMotion.matches && pair.animate) {
        transition?.cancel();
        transition = pair.animate([
          {transform: "rotateY(" + (instanceMode ? -24 : 24) + "deg)", opacity: .5},
          {transform: "rotateY(0)", opacity: 1}
        ], {duration: 160, easing: "ease-out"});
      }
    };
  };
})();
