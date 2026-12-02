(() => {
  const configured = window.PROJECT_PAGE?.benchmarkApi;
  if (!configured) {
    if (location.protocol !== "file:" && !["localhost","127.0.0.1","[::1]"].includes(location.hostname)) {
      document.getElementById("benchmark-status").textContent = "The scoring service is unavailable for this copy of the page.";
    }
    return;
  }

  const form = document.getElementById("benchmark-form");
  const trackInput = document.getElementById("benchmark-track");
  const fileInput = document.getElementById("benchmark-file");
  const runLabelInput = document.getElementById("benchmark-run-label");
  const codeInput = document.getElementById("benchmark-code");
  const status = document.getElementById("benchmark-status");
  const result = document.getElementById("benchmark-result");
  const coverage = document.getElementById("benchmark-coverage");
  const surface = document.getElementById("benchmark-surface");
  const instances = document.getElementById("benchmark-instances");
  const instanceResults = document.getElementById("benchmark-instance-results");
  const previewSample = document.getElementById("benchmark-preview-sample");
  const retry = document.getElementById("benchmark-retry");
  const download = document.getElementById("benchmark-download");
  const button = form.querySelector("button");
  const endpoint = configured.replace(/\/+$/, "");
  const percent = (value) => new Intl.NumberFormat("en", {
    style: "percent",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2
  }).format(value);
  let latestReport;

  function clearScores() {
    latestReport = undefined;
    result.hidden = true;
    document.dispatchEvent(new Event("benchmark:cleared"));
  }

  function element(tag, content) {
    const node = document.createElement(tag);
    node.textContent = content;
    return node;
  }

  function showScores(scores) {
    coverage.hidden = !Number.isInteger(scores.frames_scored);
    if (!coverage.hidden) coverage.textContent = `${scores.frames_scored.toLocaleString("en")} frames scored.`;
    const metric = (name) => scores.track === "3d"
      ? "Surface " + name : name[0].toUpperCase() + name.slice(1);
    surface.replaceChildren(...[
      [metric("recall"), scores.recall],
      [metric("precision"), scores.precision],
      [metric("IoU"), scores.iou],
      [metric("Dice"), scores.dice]
    ].map(([name, value]) => {
      const cell = document.createElement("div");
      cell.append(element("dt", name), element("dd", percent(value)));
      return cell;
    }));
    instances.replaceChildren(...Object.entries(scores.instance_detection || {}).map(([cutoff, match]) => {
      const row = document.createElement("tr");
      const label = element("th", cutoff);
      label.scope = "row";
      row.append(label, element("td", `${match.found} of ${scores.reference_instances}`),
        element("td", percent(match.recall)));
      return row;
    }));
    document.getElementById("benchmark-instance-caption").textContent = scores.instance_unit === "image-component"
      ? "One-to-one matches of connected regions within each image" : "One-to-one reference surface instance matches";
    instanceResults.hidden = !scores.instance_detection;
    latestReport = scores;
    result.hidden = false;
  }

  download.addEventListener("click", () => {
    if (!latestReport) return;
    const blob = new Blob([JSON.stringify(latestReport, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `ubid-er-3d-${latestReport.track}-score.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  async function initialize() {
    status.textContent = "Connecting to the scorer…";
    try {
      const response = await fetch(`${endpoint}/api/v1/benchmark`, {
        signal: AbortSignal.timeout(45000)
      });
      if (!response.ok) throw new Error("Benchmark unavailable");
      const benchmark = await response.json();
      benchmark.tracks = benchmark.tracks.filter(track => track.id === "2d-test" || track.id === "3d");
      if (!benchmark.tracks.length) throw new Error("BR-05 test tracks unavailable");
      const tracks = new Map(benchmark.tracks.map((track) => [track.id, track]));
      for (const track of tracks.values()) {
        const option = element("option", track.label);
        option.value = track.id;
        trackInput.append(option);
      }
      if (tracks.has("2d-test")) trackInput.value = "2d-test";
      const preview = window.PROJECT_PAGE.benchmarkPreview && endpoint === location.origin && location.hostname === "127.0.0.1";
      const limitMessage = `Maximum upload ${benchmark.maximum_upload_bytes / 2 ** 20} MiB.`;
      function selectTrack() {
        const sampleUrl = preview && window.PROJECT_PAGE.benchmarkSamples?.[trackInput.value];
        previewSample.hidden = !sampleUrl;
        if (sampleUrl) previewSample.querySelector("a").href = sampleUrl;
        fileInput.value = "";
        status.textContent = limitMessage;
        clearScores();
      }
      trackInput.addEventListener("change", selectTrack);
      fileInput.addEventListener("change", () => {clearScores(); status.textContent = limitMessage;});
      selectTrack();
      codeInput.required = benchmark.access_code_required;
      document.getElementById("benchmark-code-field").hidden = !codeInput.required;
      form.hidden = false;
      document.addEventListener("benchmark:restore-score", ({detail: scores}) => {
        if (!tracks.has(scores.track)) return;
        trackInput.value = scores.track;
        selectTrack();
        runLabelInput.value = scores.run_label ?? "";
        showScores(scores);
        status.textContent = "Scoring complete.";
      });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const file = fileInput.files[0];
        const params = new URLSearchParams({track: trackInput.value});
        if (runLabelInput.value.trim()) params.set("run_label", runLabelInput.value.trim());
        clearScores();
        if (!file || !file.name.toLowerCase().endsWith(".zip")) {
          status.textContent = "Choose a benchmark ZIP.";
          return;
        }
        if (file.size > benchmark.maximum_upload_bytes) {
          status.textContent = "The selected ZIP exceeds the upload limit.";
          return;
        }
        button.disabled = true;
        trackInput.disabled = true;
        fileInput.disabled = codeInput.disabled = runLabelInput.disabled = true;
        form.setAttribute("aria-busy", "true");
        status.textContent = "Uploading and scoring your submission…";
        try {
          const headers = { "Content-Type": "application/zip" };
          if (codeInput.required) headers.Authorization = `Bearer ${codeInput.value}`;
          const scored = await fetch(`${endpoint}/api/v1/score?${params}`, {
            method: "POST", headers, body: file
          });
          const scores = await scored.json().catch(() => ({}));
          if (!scored.ok) {
            throw new Error(typeof scores.detail === "string" ? scores.detail : "Scoring failed. Try again.");
          }
          showScores(scores);
          status.textContent = "Scoring complete.";
          document.dispatchEvent(new CustomEvent("benchmark:scored", {detail: {
            report: scores,
            receipt: scored.headers.get("X-Benchmark-Publication-Receipt")
          }}));
        } catch (error) {
          status.textContent = error.message || "Scoring failed. Try again.";
        } finally {
          button.disabled = false;
          trackInput.disabled = false;
          fileInput.disabled = codeInput.disabled = runLabelInput.disabled = false;
          form.removeAttribute("aria-busy");
        }
      });
      document.dispatchEvent(new CustomEvent("benchmark:ready", {detail: benchmark}));
    } catch {
      status.textContent = "The scorer is temporarily unavailable.";
      retry.hidden = false;
      started = false;
    }
  }

  let started = false;
  function connectWhenVisible() {
    if (started || document.getElementById("hero-ubid").hidden) return;
    started = true;
    retry.hidden = true;
    initialize();
  }
  document.addEventListener("hero:change", connectWhenVisible);
  retry.addEventListener("click", connectWhenVisible);
  connectWhenVisible();
})();
