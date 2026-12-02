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
  const seriesColors = ["#00407a", "#a05128", "#755193", "#15816e", "#a13560", "#64671d", "#2577a5"];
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
    let rows = [];
    let activeMark;
    let activeSeries;
    let instanceMode = false;
    let switching = false;
    let scrollPosition = 0;

    function closeTooltip() {
      activeMark?.classList.remove("board-mark-active");
      activeMark = undefined;
      activeSeries?.classList.remove("board-series-active");
      activeSeries = undefined;
      tooltip.hidden = true;
      highlightRow(undefined);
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
        const anchor = mark.getBoundingClientRect();
        const bounds = tooltip.getBoundingClientRect();
        const x = event?.clientX ?? anchor.left + anchor.width / 2;
        const y = event?.clientY ?? anchor.bottom;
        tooltip.style.left = `${Math.max(8, Math.min(x + 12, innerWidth - bounds.width - 8))}px`;
        tooltip.style.top = `${Math.max(8, y + 14 + bounds.height <= innerHeight - 8 ? y + 14 : y - bounds.height - 12)}px`;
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

    function renderColumns(panel, index) {
      const track = tracks[index];
      const shell = node("div", "board-column-shell");
      const scroll = node("div", "board-column-scroll");
      scroll.tabIndex = 0;
      scroll.setAttribute("role", "region");
      scroll.setAttribute("aria-label", `${track} metric scores by submitter`);
      const columns = node("div", "board-column-groups");
      columns.style.setProperty("--column-groups", rows.length);
      for (const comparison of rows) {
        const entry = comparison.entries[index];
        const column = node("div", "board-column-group");
        const bars = node("div", "board-bars");
        if (entry) {
          for (const [key, label, color] of metrics) {
            const value = entry.score[key];
            if (!Number.isFinite(value)) continue;
            const bar = node("button", "board-bar");
            bar.style.setProperty("--bar-value", `${value * 100}%`);
            bar.style.setProperty("--metric-color", color);
            registerMark(bar, comparison, `${index}/${key}`, `${track} ${label} ${formatPercent(value)}`);
            bars.append(bar);
          }
        } else {
          bars.classList.add("board-bars-missing");
          bars.append(node("span", "", `No ${track} result`));
        }
        const caption = node("div", "board-column-caption");
        caption.append(node("strong", "", comparison.submitter), node("span", "", comparison.name));
        caption.title = `${comparison.submitter} · ${comparison.name}`;
        column.append(bars, caption);
        columns.append(column);
      }
      if (!rows.length) columns.append(node("p", "board-chart-empty", "No scores available."));
      scroll.append(columns);
      shell.append(chartScale(), scroll);
      panel.replaceChildren(shell);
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
      let hasSeries = false;
      rows.forEach((comparison, rowIndex) => {
        const score = comparison.entries[index]?.score;
        if (!score?.instance_detection || !score.reference_instances) return;
        const color = seriesColors[rowIndex % seriesColors.length];
        const points = [];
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
          points.push(`${x},${y}`);
        }
        line.setAttribute("points", points.join(" "));
        line.setAttribute("stroke", color);
        lines.append(line);
        hasSeries ||= points.length > 0;
      });
      if (!hasSeries) plot.append(node("p", "board-chart-empty", "No instance scores available."));
      const ticks = node("div", "board-instance-ticks");
      ticks.setAttribute("aria-hidden", "true");
      for (const cutoff of cutoffs) {
        const tick = node("span", "", cutoff);
        tick.style.left = `${4 + Number(cutoff) * 92}%`;
        ticks.append(tick);
      }
      shell.append(chartScale(), plot, ticks, node("p", "board-instance-axis", "IoU cutoff"));
      panel.replaceChildren(node("p", "board-instance-label", "Instance recall"), shell);
    }

    function render() {
      closeTooltip();
      get("leaderboard-chart-title").textContent = instanceMode ? "Instance segmentation" : "Segmentation performance";
      const otherView = instanceMode ? "segmentation performance" : "instance segmentation";
      previous.setAttribute("aria-label", `Previous chart: ${otherView}`);
      next.setAttribute("aria-label", `Next chart: ${otherView}`);
      const legend = get("leaderboard-chart-legend");
      legend.hidden = instanceMode;
      description.hidden = !instanceMode;
      description.textContent = instanceMode ? "2D compares predicted damage regions with annotations in each image. 3D compares predicted damage instances with annotations on the bridge surface." : "";
      if (instanceMode) {
        panels.forEach(renderInstances);
        return;
      }
      legend.replaceChildren(...metrics.map(([, label, color]) => {
        const item = node("span", "", label);
        item.style.setProperty("--metric-color", color);
        return item;
      }));
      const scrollers = panels.map(renderColumns);
      for (const [index, scroll] of scrollers.entries()) {
        scroll.scrollLeft = scrollPosition;
        scroll.addEventListener("scroll", () => {
          scrollPosition = scroll.scrollLeft;
          const other = scrollers[1 - index];
          if (Math.abs(other.scrollLeft - scrollPosition) > 1) other.scrollLeft = scrollPosition;
          closeTooltip();
        });
      }
    }

    async function rotate(direction) {
      if (switching) return;
      const animate = !reducedMotion.matches && pair.animate;
      switching = true;
      closeTooltip();
      if (animate) {
        await pair.animate([{transform: "rotateY(0)", opacity: 1},
          {transform: `rotateY(${direction * 75}deg)`, opacity: 0}], {duration: 155, easing: "ease-in"}).finished;
      }
      instanceMode = !instanceMode;
      render();
      if (animate) {
        await pair.animate([{transform: `rotateY(${-direction * 75}deg)`, opacity: 0},
          {transform: "rotateY(0)", opacity: 1}], {duration: 220, easing: "ease-out"}).finished;
      }
      switching = false;
    }

    previous.addEventListener("click", () => { void rotate(-1); });
    next.addEventListener("click", () => { void rotate(1); });
    document.addEventListener("keydown", event => { if (event.key === "Escape" && !tooltip.hidden) closeTooltip(); });
    render();
    return comparisons => { rows = comparisons; render(); };
  };
})();
