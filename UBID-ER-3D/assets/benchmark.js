(() => {
  for (const block of document.querySelectorAll(".benchmark-command")) {
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "board-button";
    copy.textContent = "Copy";
    copy.addEventListener("click", async () => {
      const code = block.querySelector("code");
      try {
        await navigator.clipboard.writeText(code.textContent);
        copy.textContent = "Copied";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        copy.textContent = "Press Ctrl+C";
      }
      setTimeout(() => { copy.textContent = "Copy"; }, 2000);
    });
    block.append(copy);
  }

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
  const continuation = document.getElementById("benchmark-continuation");
  const next = document.getElementById("benchmark-next");
  const nextCode = document.getElementById("benchmark-next-code");
  const status = document.getElementById("benchmark-status");
  const progress = document.getElementById("benchmark-progress");
  const elapsed = document.getElementById("benchmark-elapsed");
  const result = document.getElementById("benchmark-result");
  const scoreCards = document.getElementById("benchmark-score-cards");
  const scoreTemplate = document.getElementById("benchmark-score-template");
  const previewSample = document.getElementById("benchmark-preview-sample");
  const retry = document.getElementById("benchmark-retry");
  const download = document.getElementById("benchmark-download");
  const button = form.querySelector("button[type=submit]");
  const capacityTip = document.getElementById("benchmark-capacity");
  const submitArea = capacityTip.parentElement;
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
    if (scores.track === "3d" && scores.review) {
      const {original_groups, exported_groups, excluded_groups} = scores.review;
      coverage.hidden = false;
      coverage.textContent = `Reviewed export · ${exported_groups.toLocaleString("en")} of ${original_groups.toLocaleString("en")} groups retained · ${excluded_groups.toLocaleString("en")} manually excluded`;
    }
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

  function scoreZip(headers, file, description, streaming) {
    const show = (message, fraction) => {
      status.textContent = description + " · " + message;
      if (fraction === undefined) progress.removeAttribute("value");
      else progress.value = fraction;
    };
    show("Uploading 0%", 0);
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.upload.addEventListener("progress", event => {
        if (!event.lengthComputable || !event.total) return;
        const fraction = event.loaded / event.total;
        show("Uploading " + Math.floor(100 * fraction) + "%", fraction);
      });
      request.upload.addEventListener("load", () => show("Uploaded 100% · Scoring…"));

      // Read only complete lines. One network chunk can split a line or contain several.
      let offset = 0;
      let terminal;
      const isStream = () => request.getResponseHeader("Content-Type")?.startsWith("application/x-ndjson");
      const readEvents = () => {
        if (!isStream()) return;
        const text = request.responseText;
        let end;
        while ((end = text.indexOf("\n", offset)) !== -1) {
          const line = text.slice(offset, end).trim();
          offset = end + 1;
          if (!line) continue;
          const event = JSON.parse(line);
          if (event.type === "progress") {
            if (event.track === "3d") {
              if (Number.isInteger(event.completed) && event.total > 0) {
                const fraction = event.completed / event.total;
                show("Scoring 3D surfaces · " + Math.floor(100 * fraction) + "%", fraction);
              } else show("Scoring 3D surfaces…");
            } else if (Number.isInteger(event.completed) && event.total > 0) {
              const fraction = event.completed / event.total;
              show("Scoring 2D · " + Math.floor(100 * fraction) + "% · " +
                event.completed.toLocaleString("en") + " of " + event.total.toLocaleString("en") + " frames", fraction);
            }
          } else if (event.type === "result" || event.type === "error") {
            terminal = event;
          }
        }
      };
      const interrupted = () => reject(new Error("The connection was interrupted. Try scoring this ZIP again."));
      request.addEventListener("progress", () => {
        try { readEvents(); } catch { request.abort(); }
      });
      request.addEventListener("load", () => {
        if (request.status === 401 && headers.Authorization && !codeInput.required) {
          document.dispatchEvent(new Event("benchmark:expired"));
          reject(new Error("Sign in again before uploading."));
          return;
        }
        try {
          if (isStream()) {
            readEvents();
            if (terminal?.type === "result") resolve(terminal);
            else if (terminal?.type === "error") reject(new Error(terminal.detail));
            else interrupted();
            return;
          }
          // Earlier scorers and errors before the stream opens use ordinary JSON.
          const report = JSON.parse(request.responseText);
          if (request.status < 200 || request.status >= 300) {
            reject(new Error(typeof report.detail === "string" ? report.detail : "Scoring failed. Try again."));
            return;
          }
          resolve({report, receipt: request.getResponseHeader("X-Benchmark-Publication-Receipt"),
            upload_code: request.getResponseHeader("X-Benchmark-Upload-Code")});
        } catch { interrupted(); }
      });
      request.addEventListener("error", interrupted);
      request.addEventListener("abort", interrupted);
      request.open("POST", endpoint + "/api/v1/score?track=auto");
      if (streaming) request.setRequestHeader("Accept", "application/x-ndjson");
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
      request.send(file);
    });
  }

  const resetTime = new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
  });
  let capacityRequest;
  let lastCapacityCheck = 0;

  function refreshCapacity(force = false) {
    if (capacityRequest || (!force && Date.now() - lastCapacityCheck < 15000)) return;
    lastCapacityCheck = Date.now();
    capacityRequest = fetch(`${endpoint}/api/v1/upload-capacity`, {
      cache: "no-store", signal: AbortSignal.timeout(10000)
    }).then(async response => {
      if (!response.ok) throw new Error("Capacity unavailable");
      const {remaining, limit, resets_at: resetsAt, busy} = await response.json();
      const reset = Date.parse(resetsAt);
      const remainingText = Number.isInteger(remaining) && Number.isInteger(limit)
        ? `${remaining} of ${limit} uploads available.` : "Shared upload count unavailable.";
      const resetText = Number.isFinite(reset) ? ` Resets ${resetTime.format(reset)}.` : "";
      capacityTip.textContent = `${remainingText}${resetText}${busy ? " The scorer is busy." : ""}`;
    }).catch(() => {
      capacityTip.textContent = "Upload capacity temporarily unavailable.";
    }).finally(() => { capacityRequest = undefined; });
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
    document.dispatchEvent(new Event("benchmark:connecting"));
    try {
      const response = await fetch(`${endpoint}/api/v1/benchmark?standings=true`, {
        signal: AbortSignal.timeout(45000)
      });
      if (!response.ok) throw new Error("Benchmark unavailable");
      const benchmark = await response.json();
      benchmark.tracks = benchmark.tracks.filter(track => track.id === "2d-test" || track.id === "3d");
      if (!benchmark.tracks.length) throw new Error("BR-05 test tracks unavailable");
      const tracks = new Set(benchmark.tracks.map(track => track.id));
      const needsLogin = Boolean(benchmark.leaderboard?.account_runs_supported);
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
      } else if (needsLogin) {
        document.getElementById("benchmark-upload-hint").textContent = "Upload either track or both together. You can add the other track later from My submissions.";
      } else if (benchmark.sequential_upload_supported) {
        document.getElementById("benchmark-upload-hint").textContent = "Add either ZIP or both. Save the first upload’s code if you want to add the other track later.";
      }
      const limit = benchmark.maximum_upload_bytes;
      document.getElementById("benchmark-upload-limit").textContent = `Maximum ${limit / 2 ** 20} MiB per ZIP.`;
      status.textContent = "";
      codeInput.required = benchmark.access_code_required;
      document.getElementById("benchmark-code-field").hidden = !codeInput.required;
      const continuationEnabled = tracks.size === 2 && benchmark.sequential_upload_supported;
      document.getElementById("benchmark-continuation-field").hidden = !continuationEnabled || needsLogin;
      if (benchmark.sequential_upload_supported) {
        capacityTip.hidden = false;
        capacityTip.textContent = "Checking available uploads…";
        submitArea.setAttribute("aria-describedby", capacityTip.id);
        button.setAttribute("aria-describedby", capacityTip.id);
        submitArea.addEventListener("pointerenter", () => refreshCapacity());
        submitArea.addEventListener("focusin", () => refreshCapacity());
        refreshCapacity();
      }
      form.hidden = needsLogin;

      let uploads = [];
      let busy = false;
      let activeUpload;
      document.addEventListener("benchmark:identity", ({detail: signedIn}) => {
        if (!needsLogin) return;
        form.hidden = !signedIn;
        if (!signedIn) {
          uploads = [];
          form.reset();
          next.hidden = true;
          nextCode.textContent = "";
          showScores([]);
          renderUploads();
          status.textContent = "";
        }
      });

      function renderUploads() {
        fileList.hidden = uploads.length === 0;
        dropzone.disabled = busy || uploads.length === tracks.size || uploads.some(upload => upload.scores?.length === 2);
        button.disabled = busy || !uploads.some(upload => !upload.scores);
        if (!capacityTip.hidden) submitArea.tabIndex = button.disabled ? 0 : -1;
        fileList.replaceChildren(...uploads.map(upload => {
          const item = document.createElement("li");
          const info = element("div");
          const scoredTracks = upload.scores?.map(({report}) => trackName(report.track)).join(" and ");
          const state = upload === activeUpload ? "In progress" : busy ? "Waiting" : "Ready to score";
          const message = element("small", upload.error || (scoredTracks ? `${scoredTracks} scored` : state));
          if (upload.error) message.className = "benchmark-file-error";
          info.append(element("strong", upload.file.name), message);
          const remove = element("button", "Remove");
          remove.type = "button";
          remove.className = "board-button";
          remove.disabled = busy;
          remove.setAttribute("aria-label", `Remove ${upload.file.name}`);
          remove.addEventListener("click", () => {
            const paired = upload.scores?.length === 1 && uploads.some(other => other !== upload && other.scores?.length === 1);
            uploads = uploads.filter(item => item !== upload);
            if (paired) uploads = uploads.map(({file}) => ({file}));
            updateResults();
            renderUploads();
            status.textContent = paired ? "Score the remaining ZIP to get a new standalone result." : "";
            dropzone.focus();
          });
          item.append(info, remove);
          return item;
        }));
      }

      function updateResults() {
        const label = runLabelInput.value.trim();
        const scored = uploads.flatMap(upload => upload.scores || [])
          .sort((a, b) => a.report.track.localeCompare(b.report.track))
          .map(({report, receipt}) => ({report: label ? {...report, run_label: label} : report, receipt}));
        showScores(scored.map(({report}) => report));
        const pendingCode = scored.length === 1 && uploads.find(upload => upload.continuationCode)?.continuationCode;
        next.hidden = !pendingCode || needsLogin;
        nextCode.textContent = needsLogin ? "" : pendingCode || "";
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
      runLabelInput.addEventListener("change", () => { if (uploads.length) updateResults(); });
      document.addEventListener("benchmark:restore-score", ({detail: reports}) => {
        if (!reports.length || reports.some(report => !tracks.has(report.track))) return;
        uploads = [];
        renderUploads();
        runLabelInput.value = reports[0].run_label ?? "";
        showScores(reports);
        status.textContent = "Scoring complete.";
      });
      document.addEventListener("benchmark:published", () => {
        uploads = [];
        runLabelInput.value = "";
        next.hidden = true;
        nextCode.textContent = "";
        renderUploads();
      });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (busy || !uploads.some(upload => !upload.scores)) return;
        const enteredCode = continuationEnabled && !needsLogin ? continuation.value.trim().toLowerCase() : "";
        if (enteredCode && uploads.length !== 1) {
          status.textContent = "Select only the ZIP for the other track when using an upload code.";
          return;
        }
        const headers = { "Content-Type": "application/zip" };
        if (needsLogin) {
          const session = sessionStorage.getItem("ubid.leaderboard.session." + endpoint);
          if (!session) {
            document.dispatchEvent(new Event("benchmark:expired"));
            return;
          }
          headers.Authorization = "Bearer " + session;
          if (runLabelInput.value.trim()) headers["X-Benchmark-Run-Label"] = encodeURIComponent(runLabelInput.value.trim());
          if (codeInput.required) headers["X-Benchmark-Access-Code"] = codeInput.value;
        } else if (codeInput.required) headers.Authorization = `Bearer ${codeInput.value}`;
        busy = true;
        document.dispatchEvent(new CustomEvent("benchmark:uploading", {detail: true}));
        fileInput.disabled = codeInput.disabled = runLabelInput.disabled = continuation.disabled = true;
        form.setAttribute("aria-busy", "true");
        progress.hidden = elapsed.hidden = false;
        const startedAt = performance.now();
        const tick = () => {
          const seconds = Math.floor((performance.now() - startedAt) / 1000);
          elapsed.textContent = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") + " elapsed";
        };
        tick();
        const timer = setInterval(tick, 1000);
        document.dispatchEvent(new CustomEvent("benchmark:scoring", {detail: runLabelInput.value.trim()}));
        renderUploads();
        try {
          // A cached service may still accept only the original cell arrays.
          // Check both files before spending a paired upload on an unsupported ZIP.
          if (!benchmark.surface_runs_supported) {
            const marker = "ubid-er-3d.surface-runs.v1";
            for (const {file} of uploads) {
              if (await file.slice(-marker.length).text() === marker) {
                updateResults();
                status.textContent = "The scorer is awaiting support for compact 3D ZIPs. Keep this ZIP and retry after the update. No files were uploaded.";
                return;
              }
            }
          }
          for (const [index, upload] of uploads.entries()) {
            if (upload.scores) continue;
            if (uploads.some(other => other.scores?.length === 2)) {
              upload.error = "The combined ZIP already contains both tracks. Remove this ZIP to continue.";
              continue;
            }
            upload.error = "";
            activeUpload = upload;
            renderUploads();
            const description = uploads.length === 2 ? `ZIP ${index + 1} of 2` : "ZIP";
            const first = uploads.find(other => other.continuationCode);
            const uploadCode = enteredCode || first?.continuationCode;
            try {
              const requestHeaders = uploadCode ? {...headers, "X-Benchmark-Upload-Code": uploadCode} : headers;
              const response = await scoreZip(requestHeaders, upload.file, description, benchmark.scoring_progress_supported);
              const payload = response.report || {};
              const isPair = payload.report_schema === "ubid-er-3d.paired-score-report.v1";
              const reports = isPair ? payload.reports : [payload];
              if (!Array.isArray(reports) ||
                  reports.length !== (isPair ? 2 : 1) || reports.some(report => !tracks.has(report?.track)) ||
                  new Set(reports.map(report => report.track)).size !== reports.length || (uploadCode && !isPair)) {
                throw new Error(typeof payload.detail === "string" ? payload.detail : "Scoring failed. Try again.");
              }
              const completed = uploads.filter(other => other !== first).flatMap(other => other.scores || []);
              const duplicate = reports.find(report => completed.some(item => item.report.track === report.track));
              if (duplicate) {
                throw new Error(`Both selected ZIPs contain ${trackName(duplicate.track)} predictions. Use the combined ZIP by itself or add one ZIP per track.`);
              }
              const receiptHeader = response.receipt;
              const receipts = receiptHeader?.split(",").map(receipt => receipt.trim()) || [];
              const scored = reports.map((report, index) => ({report, receipt: receipts[index] || null}));
              if (first && isPair) {
                const firstTrack = first.scores[0].report.track;
                first.scores = scored.filter(item => item.report.track === firstTrack);
                first.continuationCode = undefined;
                upload.scores = scored.filter(item => item.report.track !== firstTrack);
              } else {
                upload.scores = scored;
                const newCode = response.upload_code;
                if (continuationEnabled && !isPair && /^[0-9a-f]{32}$/.test(newCode)) upload.continuationCode = newCode;
              }
              if (enteredCode) continuation.value = "";
            } catch (error) {
              upload.error = error.message || "Scoring failed. Try again.";
            }
            activeUpload = undefined;
            renderUploads();
          }
          updateResults();
          if (form.hidden) return;
          status.textContent = uploads.every(upload => upload.scores)
            ? "Scoring complete." : "Check the message beneath each ZIP. Replace or retry any ZIP that could not be scored.";
        } finally {
          busy = false;
          clearInterval(timer);
          activeUpload = undefined;
          progress.hidden = elapsed.hidden = true;
          fileInput.disabled = codeInput.disabled = runLabelInput.disabled = continuation.disabled = false;
          form.removeAttribute("aria-busy");
          renderUploads();
          document.dispatchEvent(new CustomEvent("benchmark:uploading", {detail: false}));
          if (benchmark.sequential_upload_supported) refreshCapacity(true);
        }
      });
      renderUploads();
      document.dispatchEvent(new CustomEvent("benchmark:ready", {detail: benchmark}));
    } catch {
      document.dispatchEvent(new Event("benchmark:unavailable"));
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
