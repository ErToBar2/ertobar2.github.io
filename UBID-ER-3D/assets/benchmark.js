(() => {
  const configured = window.PROJECT_PAGE?.benchmarkApi;
  if (!configured) {
    if (location.protocol !== "file:" && !["localhost","127.0.0.1","[::1]"].includes(location.hostname)) {
      document.getElementById("benchmark-status").textContent = "The scoring service is unavailable for this copy of the page.";
    }
    return;
  }

  const form = document.getElementById("benchmark-form");
  const fileInput = document.getElementById("benchmark-file");
  const dropzone = document.getElementById("benchmark-dropzone");
  const fileList = document.getElementById("benchmark-upload-files");
  const runLabelInput = document.getElementById("benchmark-run-label");
  const codeInput = document.getElementById("benchmark-code");
  const status = document.getElementById("benchmark-status");
  const progress = document.getElementById("benchmark-progress");
  const result = document.getElementById("benchmark-result");
  const scoreCards = document.getElementById("benchmark-score-cards");
  const scoreTemplate = document.getElementById("benchmark-score-template");
  const previewSample = document.getElementById("benchmark-preview-sample");
  const retry = document.getElementById("benchmark-retry");
  const download = document.getElementById("benchmark-download");
  const button = form.querySelector("button[type=submit]");
  const endpoint = configured.replace(/\/+$/, "");
  const percent = (value) => new Intl.NumberFormat("en", {
    style: "percent",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2
  }).format(value);
  const trackName = track => track === "3d" ? "3D" : "2D";
  let latestReports = [];

  function element(tag, content) {
    const node = document.createElement(tag);
    node.textContent = content;
    return node;
  }

  function scoreCard(scores) {
    const card = scoreTemplate.content.cloneNode(true);
    card.querySelector("h4").textContent = `${trackName(scores.track)} performance`;
    const coverage = card.querySelector(".benchmark-coverage");
    coverage.hidden = !Number.isInteger(scores.frames_scored);
    if (!coverage.hidden) coverage.textContent = `${scores.frames_scored.toLocaleString("en")} frames scored.`;
    const metric = (name) => scores.track === "3d"
      ? "Surface " + name : name[0].toUpperCase() + name.slice(1);
    card.querySelector("dl").append(...[
      [metric("Dice"), scores.dice],
      [metric("IoU"), scores.iou],
      [metric("precision"), scores.precision],
      [metric("recall"), scores.recall]
    ].map(([name, value]) => {
      const cell = document.createElement("div");
      cell.append(element("dt", name), element("dd", percent(value)));
      return cell;
    }));
    card.querySelector("tbody").append(...Object.entries(scores.instance_detection || {}).map(([cutoff, match]) => {
      const row = document.createElement("tr");
      const label = element("th", cutoff);
      label.scope = "row";
      row.append(label, element("td", `${match.found} of ${scores.reference_instances}`),
        element("td", percent(match.recall)));
      return row;
    }));
    card.querySelector("caption").textContent = scores.instance_unit === "image-component"
      ? "One-to-one matches of connected regions within each image" : "One-to-one reference surface instance matches";
    card.querySelector(".table-scroll").hidden = !scores.instance_detection;
    return card;
  }

  function showScores(reports) {
    latestReports = reports;
    scoreCards.replaceChildren(...reports.map(scoreCard));
    result.hidden = reports.length === 0;
  }

  function scoreZip(params, headers, file, description) {
    status.textContent = `Uploading ${description}…`;
    progress.value = 0;
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.upload.addEventListener("progress", event => {
        if (event.lengthComputable) progress.value = event.loaded / event.total;
      });
      request.upload.addEventListener("load", () => {
        status.textContent = `Scoring ${description}…`;
        progress.removeAttribute("value");
      });
      request.addEventListener("load", () => resolve(request));
      const interrupted = () => reject(new Error("The connection was interrupted. Try scoring this ZIP again."));
      request.addEventListener("error", interrupted);
      request.addEventListener("abort", interrupted);
      request.open("POST", `${endpoint}/api/v1/score?${params}`);
      request.responseType = "json";
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
      request.send(file);
    });
  }

  download.addEventListener("click", () => {
    if (!latestReports.length) return;
    const paired = latestReports.length === 2;
    const report = paired ? {report_schema: "ubid-er-3d.paired-score-report.v1", reports: latestReports} : latestReports[0];
    const blob = new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `ubid-er-3d-${paired ? "br05" : report.track}-score.json`;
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
      const tracks = new Set(benchmark.tracks.map(track => track.id));
      const preview = window.PROJECT_PAGE.benchmarkPreview && endpoint === location.origin && location.hostname === "127.0.0.1";
      for (const link of previewSample.querySelectorAll("a")) {
        const track = link.dataset.sampleTrack;
        const sampleUrl = preview && tracks.has(track) && window.PROJECT_PAGE.benchmarkSamples?.[track];
        if (sampleUrl) {
          link.href = sampleUrl;
          link.hidden = previewSample.hidden = false;
        }
      }
      if (tracks.size === 1) {
        const [track] = tracks;
        document.getElementById("benchmark-upload-hint").textContent = `Add a ${trackName(track)} prediction ZIP.`;
        fileInput.multiple = false;
      } else if (!benchmark.combined_upload_supported) {
        document.getElementById("benchmark-upload-hint").textContent = "Add one ZIP per track to publish both on one leaderboard row. You can also submit either ZIP on its own.";
      }
      const limit = benchmark.maximum_upload_bytes;
      document.getElementById("benchmark-upload-limit").textContent = `Maximum ${limit / 2 ** 20} MiB per ZIP.`;
      status.textContent = "";
      codeInput.required = benchmark.access_code_required;
      document.getElementById("benchmark-code-field").hidden = !codeInput.required;
      form.hidden = false;

      let uploads = [];
      let busy = false;

      function renderUploads() {
        fileList.hidden = uploads.length === 0;
        dropzone.disabled = busy || uploads.length === tracks.size || uploads.some(upload => upload.scores?.length === 2);
        button.disabled = busy || uploads.length === 0;
        button.textContent = uploads.length && uploads.every(upload => upload.scores) ? "Score again" : "Score submission";
        fileList.replaceChildren(...uploads.map(upload => {
          const item = document.createElement("li");
          const info = element("div");
          const scoredTracks = upload.scores?.map(({report}) => trackName(report.track)).join(" and ");
          const message = element("small", upload.error || (scoredTracks ? `${scoredTracks} scored` : "Ready to score"));
          if (upload.error) message.className = "benchmark-file-error";
          info.append(element("strong", upload.file.name), message);
          const remove = element("button", "Remove");
          remove.type = "button";
          remove.className = "board-button";
          remove.disabled = busy;
          remove.setAttribute("aria-label", `Remove ${upload.file.name}`);
          remove.addEventListener("click", () => {
            uploads = uploads.filter(item => item !== upload);
            updateResults();
            renderUploads();
            status.textContent = "";
            dropzone.focus();
          });
          item.append(info, remove);
          return item;
        }));
      }

      function updateResults() {
        const scored = uploads.flatMap(upload => upload.scores || [])
          .sort((a, b) => a.report.track.localeCompare(b.report.track));
        showScores(scored.map(({report}) => report));
        if (scored.length && uploads.every(upload => upload.scores)) {
          document.dispatchEvent(new CustomEvent("benchmark:scored", {detail: scored}));
        } else {
          document.dispatchEvent(new Event("benchmark:cleared"));
        }
      }

      function addFiles(files) {
        if (busy || !files.length) return;
        const incoming = Array.from(files);
        const invalid = incoming.find(file => !file.name.toLowerCase().endsWith(".zip") || file.size === 0 || file.size > limit);
        if (invalid) {
          status.textContent = `${invalid.name} must be a non-empty ZIP of at most ${limit / 2 ** 20} MiB.`;
          return;
        }
        if (uploads.length + incoming.length > tracks.size || uploads.some(upload => upload.scores?.length === 2)) {
          status.textContent = tracks.size === 2
            ? "Use one combined ZIP or up to two single-track ZIPs. Remove a selected ZIP to replace it."
            : "Add one ZIP. Remove the selected ZIP to replace it.";
          return;
        }
        uploads.push(...incoming.map(file => ({file})));
        updateResults();
        renderUploads();
        status.textContent = `${uploads.length === 2 ? "Two ZIPs" : "One ZIP"} ready to score.`;
        if (dropzone.disabled) button.focus({preventScroll: true});
      }

      dropzone.addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", () => {
        addFiles(fileInput.files);
        fileInput.value = "";
      });
      dropzone.addEventListener("dragover", event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = dropzone.disabled ? "none" : "copy";
        dropzone.classList.toggle("is-dragover", !dropzone.disabled);
      });
      dropzone.addEventListener("dragleave", event => {
        if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove("is-dragover");
      });
      dropzone.addEventListener("drop", event => {
        event.preventDefault();
        dropzone.classList.remove("is-dragover");
        addFiles(event.dataTransfer.files);
      });
      runLabelInput.addEventListener("change", () => {
        const label = runLabelInput.value.trim();
        if (!uploads.some(upload => upload.scores?.some(({report}) => (report.run_label || "") !== label))) return;
        uploads = uploads.map(({file}) => ({file}));
        updateResults();
        renderUploads();
        status.textContent = "Run label updated. Score the ZIPs again to include it in the reports.";
      });
      document.addEventListener("benchmark:restore-score", ({detail: reports}) => {
        if (!reports.length || reports.some(report => !tracks.has(report.track))) return;
        uploads = [];
        renderUploads();
        runLabelInput.value = reports[0].run_label ?? "";
        showScores(reports);
        status.textContent = "Scoring complete.";
      });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (busy || !uploads.length) return;
        if (uploads.every(upload => upload.scores)) {
          uploads = uploads.map(({file}) => ({file}));
          updateResults();
        }
        const params = new URLSearchParams({track: "auto"});
        const label = runLabelInput.value.trim();
        if (label) params.set("run_label", label);
        const headers = { "Content-Type": "application/zip" };
        if (codeInput.required) headers.Authorization = `Bearer ${codeInput.value}`;
        busy = true;
        fileInput.disabled = codeInput.disabled = runLabelInput.disabled = true;
        form.setAttribute("aria-busy", "true");
        progress.hidden = false;
        renderUploads();
        try {
          for (const [index, upload] of uploads.entries()) {
            if (upload.scores) continue;
            upload.error = "";
            const description = uploads.length === 2 ? `ZIP ${index + 1} of 2` : "your ZIP";
            try {
              const response = await scoreZip(params, headers, upload.file, description);
              const payload = response.response || {};
              const isPair = payload.report_schema === "ubid-er-3d.paired-score-report.v1";
              const reports = isPair ? payload.reports : [payload];
              if (response.status < 200 || response.status >= 300 || !Array.isArray(reports) ||
                  reports.length !== (isPair ? 2 : 1) || reports.some(report => !tracks.has(report?.track)) ||
                  new Set(reports.map(report => report.track)).size !== reports.length) {
                throw new Error(typeof payload.detail === "string" ? payload.detail : "Scoring failed. Try again.");
              }
              const completed = uploads.flatMap(other => other.scores || []);
              const duplicate = reports.find(report => completed.some(item => item.report.track === report.track));
              if (duplicate) {
                throw new Error(`Both selected ZIPs contain ${trackName(duplicate.track)} predictions. Use the combined ZIP by itself or add one ZIP per track.`);
              }
              const receiptHeader = response.getResponseHeader("X-Benchmark-Publication-Receipt");
              const receipts = receiptHeader?.split(",").map(receipt => receipt.trim()) || [];
              upload.scores = reports.map((report, index) => ({report, receipt: receipts[index] || null}));
            } catch (error) {
              upload.error = error.message || "Scoring failed. Try again.";
            }
            renderUploads();
          }
          updateResults();
          status.textContent = uploads.every(upload => upload.scores)
            ? "Scoring complete." : "Check the message beneath each ZIP. Replace or retry any ZIP that could not be scored.";
        } finally {
          busy = false;
          progress.hidden = true;
          fileInput.disabled = codeInput.disabled = runLabelInput.disabled = false;
          form.removeAttribute("aria-busy");
          renderUploads();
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
