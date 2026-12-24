(() => {
  const endpoint = window.PROJECT_PAGE?.benchmarkApi?.replace(/\/+$/, "");
  const preview = window.PROJECT_PAGE?.benchmarkPreview && endpoint === location.origin && location.hostname === "127.0.0.1";

  const get = (id) => document.getElementById(id);
  const node = (tag, text) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const percentage = new Intl.NumberFormat("en", {style: "percent", maximumFractionDigits: 2, minimumFractionDigits: 2});
  const dates = new Intl.DateTimeFormat("en", {dateStyle: "medium", timeZone: "UTC"});
  const availability = {"open-source": "Open source", "weights-available": "Weights available", "on-request": "On request", private: "Private"};
  const metricNames = ["dice", "iou", "precision", "recall"];
  const cutoffs = ["0.01", "0.25", "0.50", "0.90"];
  // Frozen BR-05 paper predictions, checked by benchmark-backend/verify_pilot.py.
  const paperBaselines = new Map([
    ["2d-test", {
      protocol: "ubid-er-3d.br05.2d-test.paper.v1",
      reference_sha256: "8e336c1098b337961e3719a262af033c6b05a9f0f0f0b0e7768c6738d01c097f",
      method: "YOLO26m · B (all projections)",
      score: {dice: 0.1995788609206258, iou: 0.1108512095246106,
        precision: 0.15956328086581129, recall: 0.26638285490997204, reference_instances: 328,
        instance_detection: {"0.01": {found: 244}, "0.25": {found: 165}, "0.50": {found: 113}, "0.90": {found: 0}}}
    }],
    ["3d", {
      protocol: "ubid-er-3d.br05.paper.v1",
      reference_sha256: "b3e5eb78cd8577af5331ddbf349270cb5cf2660e9382797796b526d38ed059af",
      method: "YOLO26m · B + Labell3D",
      score: {dice: 0.035794961196693655, iou: 0.018223637802345607,
        precision: 0.01835310777468854, recall: 0.7209280029216405, reference_instances: 28,
        instance_detection: {"0.01": {found: 27}, "0.25": {found: 22}, "0.50": {found: 14}, "0.90": {found: 0}}}
    }]
  ]);
  const sessionKey = `ubid.leaderboard.session.${endpoint}`;
  const oauthKey = `ubid.leaderboard.oauth.${endpoint}`;
  const latestUrl = new URL(location.href);
  const returnedCode = latestUrl.searchParams.get("code");
  const returnedState = latestUrl.searchParams.get("state");
  const returnedError = latestUrl.searchParams.get("error");
  if (returnedState && (returnedCode || returnedError)) {
    for (const key of ["code", "state", "error", "error_description", "error_uri"]) latestUrl.searchParams.delete(key);
    history.replaceState(null, "", latestUrl);
  }

  const boardStatus = get("leaderboard-status");
  const publication = get("benchmark-publication");
  const publishOffer = get("benchmark-publish-offer");
  const publishForm = get("benchmark-publish-form");
  const publishStatus = get("benchmark-publish-status");
  const publishConsent = publishForm.elements.consent;
  const publishButton = publishForm.querySelector("[type=submit]");
  const publishCancel = get("benchmark-publish-cancel");
  const modelInput = publishForm.elements.model_name;
  const detailFields = [...publishForm.querySelectorAll(".board-fields [name]")];
  let modelEdited = false;
  let drafting = false;
  let publishing = false;
  modelInput.addEventListener("input", () => { modelEdited = true; });
  const authStatus = get("leaderboard-auth-status");
  const minePanel = get("leaderboard-mine");
  const adminPanel = get("leaderboard-admin");
  const workbookPanel = get("leaderboard-workbook");
  const workbookForm = get("leaderboard-workbook-form");
  const workbookFile = get("leaderboard-workbook-file");
  const workbookStatus = get("leaderboard-workbook-status");
  const downloadWorkbook = get("leaderboard-workbook-download");
  const workbookMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const banForm = get("leaderboard-ban-form");
  const banAccount = get("leaderboard-ban-account");
  const moderation = get("moderation");
  const editDialog = get("leaderboard-edit");
  const editForm = get("leaderboard-edit-form");
  const editStatus = get("leaderboard-edit-status");
  const editFields = publishForm.querySelector(".board-fields").cloneNode(true);
  editFields.querySelector("select").id = "leaderboard-edit-availability";
  editFields.querySelector("label[for]").htmlFor = "leaderboard-edit-availability";
  editForm.prepend(editFields);
  const adminEntries = new Map();
  let editingId;
  if (preview) get("benchmark-publish-note").textContent = "You can fill this in while your ZIP is scored. Publishing here only updates the local preview.";

  let config;
  const tracks = new Map(paperBaselines);
  const liveTracks = new Set();
  let session;
  let account;
  let pendingScores;
  const loginMessage = get("benchmark-auth-status");
  const historyView = window.createSubmissionHistory({
    api, node, get, percentage,
    canMerge: () => Boolean(config?.published_merge_supported),
    async merged(result) {
      await Promise.all([refreshPublic(result.entries[0].id), minePanel.open && refreshMine(), adminPanel.open && refreshAdmin()]);
    },
    changed(reset = true) {
      if (reset) publishConsent.checked = false;
      updatePublicationForm();
    },
    review(scores) {
      clearDraft();
      document.dispatchEvent(new CustomEvent("benchmark:restore-score", {detail: scores.map(item => item.report)}));
      showPublishOffer(scores);
      showDraft(scores[0].report.run_label);
      get("benchmark-result").scrollIntoView({block: "start"});
    }
  });
  const entries = new Map();
  let publicRequest = 0;
  const tableBody = get("leaderboard-body");
  let activeRow;
  let activeCell;
  const renderCharts = window.createLeaderboardCharts(value => percentage.format(value), cutoffs, (id, scoreKey) => {
    activeRow?.classList.remove("board-row-highlight");
    activeCell?.classList.remove("board-cell-highlight");
    activeRow = id && tableBody.querySelector(`tr[data-comparison-id="${CSS.escape(id)}"]`);
    activeCell = activeRow?.querySelector(`td[data-score-key="${scoreKey}"]`);
    activeRow?.classList.add("board-row-highlight");
    if (!activeCell) return;
    activeCell.classList.add("board-cell-highlight");
    const scroller = tableBody.closest(".board-table");
    const viewport = scroller.getBoundingClientRect();
    const bounds = activeCell.getBoundingClientRect();
    if (bounds.left < viewport.left || bounds.right > viewport.right) {
      scroller.scrollLeft += bounds.left - viewport.left - (viewport.width - bounds.width) / 2;
    }
  });

  async function api(path, {body, authenticated = false} = {}) {
    const headers = {};
    const requestSession = authenticated && session;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (requestSession) headers.Authorization = `Bearer ${requestSession}`;
    const response = await fetch(`${endpoint}/api/v1${path}`, {
      method: body === undefined ? "GET" : "POST", headers,
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000)
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    if (response.status === 401 && requestSession && requestSession === session) setAccount();
    const fallback = response.status === 422 ? "Check the form fields and try again." : "The leaderboard request failed. Try again.";
    throw new Error(typeof data.detail === "string" ? data.detail : fallback);
  }

  function setAccount(token, details) {
    session = token;
    account = details;
    if (token) sessionStorage.setItem(sessionKey, token);
    else sessionStorage.removeItem(sessionKey);
    get("leaderboard-signin").hidden = Boolean(account);
    get("leaderboard-signout").hidden = !account;
    get("leaderboard-account").hidden = !account;
    get("leaderboard-account").textContent = account ? `Signed in as ${account.login}` : "";
    minePanel.hidden = !account;
    adminPanel.hidden = !account?.is_admin;
    workbookPanel.hidden = !account?.is_admin || !config?.moderator_workbook_supported;
    get("benchmark-manage").hidden = !account;
    if (!account?.is_admin) {
      adminEntries.clear();
      workbookForm.reset();
      workbookStatus.textContent = "";
      if (editDialog.open) editDialog.close();
    }
    if (!account) {
      pendingScores = undefined;
      publication.hidden = true;
      publishStatus.textContent = "";
      get("benchmark-publish-summary").textContent = "";
      clearDraft();
      minePanel.open = false;
      adminPanel.open = false;
      banForm.reset();
      banForm.hidden = true;
      get("leaderboard-admin-table").hidden = true;
      banAccount.replaceChildren();
      get("leaderboard-admin-body").replaceChildren();
      get("leaderboard-mine-list").replaceChildren();
    }
    if (config?.account_runs_supported) {
      loginMessage.textContent = "";
      historyView.setAccount(account);
      document.dispatchEvent(new CustomEvent("benchmark:identity", {detail: Boolean(account)}));
    }
    updatePublicationForm();
    openModerationTools();
  }

  function updatePublicationForm() {
    const ready = Boolean(account && pendingScores);
    publishForm.hidden = !drafting;
    get("benchmark-publish-signin").hidden = Boolean(account) || !pendingScores;
    publishConsent.closest("label").hidden = publishButton.hidden = !ready;
    const target = historyView.selected();
    publishButton.textContent = target?.status === "published" ? "Add to existing row" :
      target || pendingScores?.length === 2 ? "Publish both scores" : "Publish results";
    publishConsent.disabled = publishButton.disabled = !ready || publishing ||
      (config?.account_runs_supported && !historyView.ready());
    publishCancel.hidden = !pendingScores;
    publishCancel.disabled = publishing;
    if (!ready) publishConsent.checked = false;
    publishOffer.hidden = !pendingScores || !publication.hidden;
    publishOffer.setAttribute("aria-expanded", String(!publication.hidden));
  }

  function showDraft(label) {
    drafting = true;
    publication.hidden = false;
    if (!modelEdited && label) modelInput.value = label;
    updatePublicationForm();
  }

  function clearDraft() {
    publishForm.reset();
    drafting = modelEdited = false;
    updatePublicationForm();
  }

  function showPublishOffer(scores = []) {
    const valid = scores.length && scores.every(item => item.receipt);
    if (!valid || scores.some((item, index) => item.receipt !== pendingScores?.[index]?.receipt)
        || scores.length !== pendingScores?.length) publishConsent.checked = false;
    pendingScores = valid ? scores : undefined;
    if (config?.account_runs_supported) historyView.setScores(pendingScores);
    publishStatus.textContent = "";
    get("benchmark-publish-summary").textContent = pendingScores?.map(({report}) =>
      `${report.track === "3d" ? "3D" : "2D"} Dice ${percentage.format(report.dice)}`).join(" · ") || "";
    if (!drafting) publication.hidden = true;
    updatePublicationForm();
  }

  function hexRandom() {
    return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function signIn(intent) {
    const state = hexRandom();
    const verifier = hexRandom();
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    // Only carry editable fields across the one-time redirect. Consent is never restored.
    const draft = drafting && pendingScores ? Object.fromEntries(detailFields.map(field => [field.name, field.value])) : undefined;
    sessionStorage.setItem(oauthKey, JSON.stringify({state, verifier, intent, scores: pendingScores, draft, started: Date.now()}));
    const url = new URL(preview ? "/__preview/authorize" : "https://github.com/login/oauth/authorize", location.origin);
    url.search = new URLSearchParams({client_id: config.github_client_id, redirect_uri: config.github_callback_url,
      scope: "user:email", state, code_challenge: challenge, code_challenge_method: "S256"});
    location.assign(url);
  }

  async function resumeSignIn() {
    if (!returnedState || (!returnedCode && !returnedError)) {
      const previous = sessionStorage.getItem(sessionKey);
      if (previous) {
        session = previous;
        setAccount(previous, await api("/auth/me", {authenticated: true}));
      } else setAccount();
      return;
    }
    const login = JSON.parse(sessionStorage.getItem(oauthKey) || "null");
    sessionStorage.removeItem(oauthKey);
    if (!login || returnedState !== login.state || Date.now() - login.started > 15 * 60 * 1000) {
      throw new Error("The GitHub sign-in request expired or did not match. Start sign-in again.");
    }
    const scores = login.scores || (login.score ? [login.score] : []);
    if (scores.length && scores.every(({report}) => tracks.has(report.track))) {
      document.dispatchEvent(new CustomEvent("benchmark:restore-score", {detail: scores.map(({report}) => report)}));
      showPublishOffer(scores);
      if (login.intent === "publish" || login.draft) {
        showDraft(scores[0].report.run_label);
        if (login.draft) {
          for (const field of detailFields) {
            if (typeof login.draft[field.name] === "string") field.value = login.draft[field.name];
          }
          modelEdited = true;
        }
      }
    }
    location.hash = login.intent === "submit" ? "benchmark" :
      login.intent === "publish" ? "benchmark-publication" : "moderation";
    if (returnedError) throw new Error("GitHub sign-in was cancelled. You can try again.");
    const response = await api("/auth/github", {body: {code: returnedCode, verifier: login.verifier}});
    setAccount(response.session, response.account);
    if (login.intent === "submit") get("run-history").scrollIntoView({block: "start"});
  }

  function safeLink(label, href) {
    if (!href) return null;
    let url;
    try { url = new URL(href); } catch { return null; }
    if (!["https:", "http:"].includes(url.protocol)) return null;
    const link = node("a", label);
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  }

  function cell(value, text = false) {
    const td = node("td", value);
    if (text) td.className = "board-text-cell";
    return td;
  }

  function modelCell(entry) {
    const {metadata, score} = entry;
    const td = cell(undefined, true);
    td.append(node("strong", metadata.model_name));
    if (entry.paper && metadata.model_version.endsWith(" + Labell3D")) {
      const version = node("small", metadata.model_version.replace(/Labell3D$/, ""));
      const link = node("a", "Labell");
      link.append(node("span", "3D"));
      link.lastElementChild.className = "project-3d";
      link.href = "#hero-labell3d";
      version.append(link);
      td.append(version);
    } else if (metadata.model_version) td.append(node("small", metadata.model_version));
    const links = [["Code", metadata.code_url], ["Weights", metadata.weights_url], ["Paper", metadata.paper_url]]
      .map(([label, href]) => safeLink(label, href)).filter(Boolean);
    if (metadata.architecture || links.length || score.by_bridge) {
      const details = node("details");
      details.append(node("summary", "Method details"));
      if (metadata.architecture) details.append(node("p", metadata.architecture));
      if (score.by_bridge) {
        const metrics = node("ul");
        for (const [bridge, metric] of Object.entries(score.by_bridge)) {
          metrics.append(node("li", `${bridge} Dice ${percentage.format(metric.dice)}`));
        }
        details.append(metrics);
      }
      details.append(...links);
      td.append(details);
    }
    return td;
  }

  function trackRows(id) {
    const rows = entries.get(id) || [];
    const baseline = paperBaselines.get(id);
    const track = tracks.get(id);
    if (baseline.reference_sha256 !== track.reference_sha256 || baseline.protocol !== track.protocol) return rows;
    return [{id: `paper-${id}`, paper: true, score: baseline.score, metadata: {
      model_name: "Baseline (WACV 2027)", model_version: baseline.method,
      display_name: "Bartczak et al.", affiliation: "KU Leuven"
    }}, ...rows];
  }

  function compareTracks() {
    const groups = new Map();
    for (const [index, track] of [...paperBaselines.keys()].entries()) {
      for (const entry of trackRows(track)) {
        const key = entry.paper ? "paper" : entry.pair_id ? `pair-${entry.pair_id}` : `standalone-${index}-${entry.id}`;
        if (!groups.has(key)) groups.set(key, [[], []]);
        groups.get(key)[index].push(entry);
      }
    }
    const comparisons = [];
    for (const [key, [left, right]] of groups) {
      const pairs = left.length <= 1 && right.length <= 1 ? [[left[0], right[0]]] :
        [...left.map(entry => [entry, undefined]), ...right.map(entry => [undefined, entry])];
      for (const pair of pairs) {
        const entry = pair[0] || pair[1];
        const id = pairs.length === 1 ? key : `standalone-${pair[0] ? 0 : 1}-${entry.id}`;
        comparisons.push({id, entries: pair, name: entry.metadata.model_name,
          submitter: entry.metadata.display_name, rank: entry.paper ? 0 : Math.min(...pair.filter(Boolean).map(row => row.rank))});
      }
    }
    return comparisons.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  function renderTable(comparisons, mode) {
    const body = document.createDocumentFragment();
    for (const comparison of comparisons) {
      const {id, entries: pair} = comparison;
      const entry = pair[0] || pair[1];
      const {metadata} = entry;
      const row = node("tr");
      row.dataset.comparisonId = id;
      if (entry.paper) row.className = "board-paper-row";
      const author = cell(metadata.display_name, true);
      if (metadata.affiliation) author.append(node("small", metadata.affiliation));
      if (metadata.contact_email) {
        const email = node("a", "Email");
        email.href = `mailto:${encodeURIComponent(metadata.contact_email).replace("%40", "@")}`;
        author.append(email);
      }
      const contact = safeLink("Profile", metadata.contact_url);
      if (contact) author.append(contact);
      const model = modelCell(entry);
      if (entry.paper && pair[1] && pair[1] !== entry) {
        model.append(modelCell(pair[1]).querySelector("small"));
      } else if (!entry.paper) {
        const ranks = pair.flatMap((item, index) => item ? [`${index === 0 ? "2D" : "3D"} #${item.rank}`] : []);
        model.append(node("small", ranks.join(" · ")));
        const access = availability[metadata.availability];
        if (access) model.append(node("small", access === "Private" ? "Private model" : access));
      }
      row.append(model, author);
      pair.forEach((result, index) => {
        const score = result?.score;
        if (mode === "segmentation") for (const [metricIndex, key] of metricNames.entries()) {
          const metric = cell(Number.isFinite(score?.[key]) ? percentage.format(score[key]) : "—");
          metric.dataset.scoreKey = `${index}/${key}`;
          metric.dataset.heading = (index === 0 ? "2D " : "3D ") + ["Dice", "IoU", "Precision", "Recall"][metricIndex];
          if (!result) metric.title = `No ${index === 0 ? "2D" : "3D"} result`;
          if (!metricIndex) metric.className = "board-track-start";
          row.append(metric);
        }
        if (mode === "instance") for (const cutoff of cutoffs) {
          const found = score?.instance_detection?.[cutoff]?.found;
          const total = score?.reference_instances;
          const match = Number.isInteger(found) && total > 0;
          const count = cell(match ? `${found}/${total}` : "—");
          count.dataset.scoreKey = `${index}/${cutoff}`;
          count.dataset.heading = (index === 0 ? "2D " : "3D ") + cutoff;
          if (match) count.append(node("small", percentage.format(found / total)));
          count.className = "board-match-value" + (cutoff === cutoffs[0] ? " board-track-start" : "");
          row.append(count);
        }
      });
      body.append(row);
    }
    if (!comparisons.length) {
      const empty = cell("No benchmark scores available.");
      empty.colSpan = 10;
      const row = node("tr");
      row.append(empty);
      body.append(row);
    }
    tableBody.replaceChildren(body);
  }

  const renderStandings = window.createStandings({get, node, renderTable, renderCharts, metricNames, cutoffs});
  const snapshotKey = "ubid.public-standings.v1." + endpoint;
  const snapshotLifetime = 120000;
  let loadedAt = 0;
  let inFlight = false;
  function message(text, retry = false) {
    get("standings-message").hidden = !text;
    boardStatus.textContent = text;
    get("standings-retry").hidden = !retry;
    get("standings-refresh").disabled = inFlight;
    get("standings-retry").disabled = inFlight;
  }

  function showPublic(results, timestamp = Date.now(), revealId) {
    // Replace both tracks together. Never display a new track alongside stale entries.
    const current = [...paperBaselines.keys()].filter(key => results?.[key]);
    if (!current.length || current.some(key => !Array.isArray(results[key].entries) ||
        results[key].reference?.id !== key || results[key].entries.some(row => row.score?.track !== key ||
          !row.metadata?.model_name))) throw new Error("Missing leaderboard results.");
    if ([...liveTracks].some(key => !current.includes(key))) throw new Error("Missing track.");
    entries.clear();
    for (const key of current) {
      tracks.set(key, results[key].reference);
      entries.set(key, results[key].entries);
    }
    renderStandings(compareTracks(), revealId);
    loadedAt = timestamp;
  }

  function acceptPublic(results, revealId) {
    showPublic(results, Date.now(), revealId);
    inFlight = false;
    message("");
    try { sessionStorage.setItem(snapshotKey, JSON.stringify({timestamp: loadedAt, results})); } catch {}
  }

  function failedPublic() {
    inFlight = false;
    if (!loadedAt || Date.now() - loadedAt > snapshotLifetime) {
      entries.clear();
      loadedAt = 0;
      renderStandings(compareTracks());
      message("Published results are unavailable. Only the paper baseline is shown.", true);
      return;
    }
    message("Showing saved results. Could not check for updates.", true);
  }

  async function refreshPublic(revealId) {
    const request = ++publicRequest;
    inFlight = true;
    message("Updating published results…");
    try {
      // The fallback keeps older standalone preview servers usable.
      const result = await api("/leaderboard/overview").catch(async error => {
        if (config?.published_merge_supported || !liveTracks.size) throw error;
        return Object.fromEntries(await Promise.all([...liveTracks].map(async track =>
          [track, await api("/leaderboard?track=" + track)])));
      });
      if (request === publicRequest) acceptPublic(result, revealId);
    } catch {
      if (request === publicRequest) failedPublic();
    }
  }

  function startLoading() {
    inFlight = true;
    if (!loadedAt) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(snapshotKey));
        const age = Date.now() - saved.timestamp;
        if (age >= 0 && age < snapshotLifetime) showPublic(saved.results, saved.timestamp);
        else sessionStorage.removeItem(snapshotKey);
      } catch {}
    }
    message(loadedAt ? "Showing recent results while checking for updates…" : "Loading published results…");
  }

  function checkFreshness() {
    if (!document.hidden && !get("hero-ubid").hidden && loadedAt &&
        Date.now() - loadedAt > 30000 && !inFlight && config) void refreshPublic();
  }
  get("standings-refresh").addEventListener("click", () => refreshPublic());
  get("standings-retry").addEventListener("click", () => {
    if (!config) get("benchmark-retry").click();
    else void refreshPublic();
  });
  document.addEventListener("visibilitychange", checkFreshness);
  document.addEventListener("hero:change", checkFreshness);
  document.addEventListener("benchmark:connecting", startLoading);
  document.addEventListener("benchmark:unavailable", failedPublic);

  function actionButton(text, id, action) {
    const button = node("button", text);
    button.type = "button";
    button.className = "board-button";
    button.dataset.entry = id;
    button.dataset.action = action;
    return button;
  }

  async function refreshMine() {
    const status = get("leaderboard-mine-status");
    const requestSession = session;
    status.textContent = "Loading your results…";
    try {
      const rows = await api("/leaderboard/mine", {authenticated: true});
      if (requestSession !== session) return;
      const list = rows.map((entry) => {
        const li = node("li");
        const runId = entry.run_id || entry.pair_id || entry.id;
        li.append(node("span", `${entry.metadata.model_name} · ${entry.score.track === "3d" ? "3D" : "2D"} · ${entry.status} · Run ${runId.slice(0, 12)}`));
        if (entry.status === "published") li.append(actionButton("Withdraw result", entry.id, "withdraw"));
        return li;
      });
      get("leaderboard-mine-list").replaceChildren(...list);
      status.textContent = rows.length ? "" : "You have no published results.";
    } catch (error) {
      status.textContent = error.message;
    }
  }

  async function refreshAdmin() {
    const status = get("leaderboard-admin-status");
    const requestSession = session;
    status.textContent = "Loading moderation records…";
    try {
      const rows = await api("/admin/entries", {authenticated: true});
      if (requestSession !== session) return;
      adminEntries.clear();
      for (const entry of rows) adminEntries.set(entry.id, entry);
      const owners = new Map(rows.map((row) => [row.author.id, row]));
      const selected = banAccount.value;
      banAccount.replaceChildren(...[...owners.values()].map((row) => {
        const ban = row.ban ? (row.ban.until ? ` · blocked until ${dates.format(new Date(row.ban.until))}` : " · blocked indefinitely") : "";
        const option = node("option", `${row.author.login} (${row.author.id})${ban}`);
        option.value = row.author.id;
        return option;
      }));
      if (owners.has(selected)) banAccount.value = selected;
      const body = document.createDocumentFragment();
      for (const entry of rows) {
        const row = node("tr");
        const contact = cell(entry.author.login, true);
        contact.append(node("small", entry.author.email));
        const action = cell();
        action.append(actionButton("Edit details", entry.id, "edit"));
        if (entry.status === "published") action.append(actionButton("Hide result", entry.id, "hide"));
        if (entry.status === "hidden") action.append(actionButton("Restore result", entry.id, "restore"));
        row.append(modelCell(entry), cell(entry.score.track), contact, cell(entry.status), action);
        body.append(row);
      }
      get("leaderboard-admin-body").replaceChildren(body);
      banForm.hidden = rows.length === 0;
      get("leaderboard-admin-table").hidden = rows.length === 0;
      status.textContent = rows.length ? "" : "There are no entries to moderate yet.";
    } catch (error) {
      status.textContent = error.message;
    }
  }

  document.addEventListener("benchmark:ready", async ({detail}) => {
    if (!detail.leaderboard) {
      renderStandings(compareTracks());
      message("Offline preview · Paper baseline only");
      return;
    }
    config = detail.leaderboard;
    for (const track of detail.tracks) {
      if (!paperBaselines.has(track.id)) continue;
      liveTracks.add(track.id);
      tracks.set(track.id, track);
    }
    document.querySelector("[data-live-leaderboard]").hidden = false;
    get("moderation-unavailable").hidden = true;
    if (detail.standings) {
      try { acceptPublic(detail.standings); } catch { failedPublic(); }
    } else if (detail.standings === null) failedPublic();
    else void refreshPublic();
    try {
      await resumeSignIn();
    } catch (error) {
      setAccount();
      loginMessage.textContent = error.message;
      authStatus.textContent = error.message;
      if (!publication.hidden) publishStatus.textContent = error.message;
    }
  }, {once: true});

  function openModerationTools() {
    if (moderation.hidden || !account?.is_admin) return;
    if (adminPanel.open) void refreshAdmin();
    else adminPanel.open = true;
  }
  window.addEventListener("hashchange", openModerationTools);
  get("leaderboard-edit-cancel").addEventListener("click", () => editDialog.close());

  function formMetadata(form) {
    const fields = Object.fromEntries([...new FormData(form)].filter(([name, value]) => name !== "consent" && value.trim()));
    const contact = fields.public_contact?.trim();
    delete fields.public_contact;
    if (contact) fields[/^https?:\/\//i.test(contact) ? "contact_url" : "contact_email"] = contact;
    return fields;
  }

  editForm.addEventListener("submit", async event => {
    event.preventDefault();
    const id = editingId;
    const button = editForm.querySelector("[type=submit]");
    button.disabled = true;
    editStatus.textContent = "Saving changes…";
    try {
      await api(`/admin/entries/${id}/metadata`, {body: formMetadata(editForm), authenticated: true});
      editDialog.close();
      await Promise.all([refreshAdmin(), refreshPublic(), historyView.refresh()]);
      get("leaderboard-admin-status").textContent = "Submission details updated.";
    } catch (error) {
      editStatus.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  if (!endpoint) { renderStandings(compareTracks()); message("Offline preview · Paper baseline only"); }

  document.addEventListener("benchmark:scoring", ({detail}) => {
    if (!config) return;
    showPublishOffer();
    showDraft(detail);
  });
  document.addEventListener("benchmark:uploading", ({detail}) => {
    if (!config?.account_runs_supported) return;
    historyView.setBusy(detail);
    get("leaderboard-signout").disabled = detail;
    if (!detail) void historyView.refresh();
  });
  document.addEventListener("benchmark:expired", () => {
    setAccount();
    loginMessage.textContent = "Your session expired. Sign in again to view your saved scores or retry the upload.";
  });
  document.addEventListener("benchmark:scored", ({detail}) => showPublishOffer(detail));
  document.addEventListener("benchmark:cleared", () => showPublishOffer());
  publishOffer.addEventListener("click", () => {
    showDraft(pendingScores?.[0].report.run_label);
    modelInput.focus();
  });
  publishCancel.addEventListener("click", () => {
    publication.hidden = true;
    clearDraft();
    if (config?.account_runs_supported) {
      historyView.reset();
      showPublishOffer();
      document.dispatchEvent(new Event("benchmark:published"));
      void historyView.refresh();
      get("run-history").scrollIntoView({block: "start"});
      return;
    }
    publishOffer.focus();
  });
  for (const button of document.querySelectorAll("[data-board-signin]")) {
    if (preview) button.textContent = "Continue with preview account";
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await signIn(button.dataset.boardSignin);
      } catch (error) {
        const status = button.dataset.boardSignin === "submit" ? loginMessage :
          button.dataset.boardSignin === "publish" ? publishStatus : authStatus;
        status.textContent = error.message;
        button.disabled = false;
      }
    });
  }
  get("leaderboard-signout").addEventListener("click", async () => {
    if (!session) return;
    const revocation = api("/auth/logout", {body: {}, authenticated: true});
    setAccount();
    authStatus.textContent = "Signing out…";
    try {
      await revocation;
      if (!session) authStatus.textContent = "Signed out.";
    } catch {
      if (!session) authStatus.textContent = "Signed out on this device. The server could not confirm session revocation.";
    }
  });

  async function transferWorkbook(file) {
    if (!session || workbookPanel.hidden) return;
    const requestSession = session;
    const apply = workbookForm.querySelector("[type=submit]");
    downloadWorkbook.disabled = apply.disabled = workbookFile.disabled = true;
    workbookStatus.textContent = file ? "Applying workbook changes…" : "Preparing workbook…";
    try {
      const headers = {Authorization: `Bearer ${requestSession}`};
      if (file) headers["Content-Type"] = workbookMime;
      const response = await fetch(`${endpoint}/api/v1/admin/workbook`, {
        method: file ? "POST" : "GET", body: file, headers, cache: "no-store", signal: AbortSignal.timeout(60000)
      });
      if (requestSession !== session) return;
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(typeof data.detail === "string" ? data.detail : "The workbook request failed. Try again.");
      }
      if (file) {
        const {updated, deleted} = await response.json();
        if (requestSession !== session) return;
        workbookForm.reset();
        workbookStatus.textContent = `${updated} updated · ${deleted} deleted`;
        await Promise.all([refreshAdmin(), refreshPublic(), historyView.refresh()]);
      } else {
        const blob = await response.blob();
        if (requestSession !== session) return;
        const url = URL.createObjectURL(blob);
        const link = node("a");
        link.href = url;
        link.download = "UBID-ER-3D-submissions.xlsx";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        workbookStatus.textContent = "Workbook downloaded.";
      }
    } catch (error) {
      if (requestSession === session) workbookStatus.textContent = error.message;
    } finally {
      downloadWorkbook.disabled = apply.disabled = workbookFile.disabled = false;
    }
  }

  downloadWorkbook.addEventListener("click", () => { void transferWorkbook(); });
  workbookForm.addEventListener("submit", event => {
    event.preventDefault();
    if (workbookFile.files.length) void transferWorkbook(workbookFile.files[0]);
  });

  publishForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!pendingScores || !account || publishing || !publishConsent.checked) return;
    const scores = pendingScores;
    if (config.account_runs_supported && !historyView.ready()) return;
    const target = historyView.selected();
    const paired = scores.length === 2 || Boolean(target);
    const receipts = scores.length === 2 ? {receipts: scores.map(item => item.receipt)} :
      {receipt: scores[0].receipt, ...(target ? {attach_to: target.attach_to} : {})};
    const consent = new FormData(publishForm).get("consent");
    const metadata = target?.status === "published" ? target.metadata : formMetadata(publishForm);
    publishing = true;
    if (config.account_runs_supported) historyView.publishing(true);
    get("leaderboard-signout").disabled = true;
    updatePublicationForm();
    publishStatus.textContent = paired ? "Publishing both scores…" : "Publishing your score…";
    try {
      const posted = await api("/leaderboard", {body: {...receipts, metadata, consent: consent === "on"}, authenticated: true});
      if (pendingScores === scores) {
        pendingScores = undefined;
        if (config.account_runs_supported) historyView.reset();
        clearDraft();
        const link = node("a", "View leaderboard");
        link.href = "#leaderboard";
        const message = target ? "Both scores are on run " + target.run_id.slice(0, 12) + ". " :
          paired ? "Both scores were published on one row. " : "Score published. ";
        publishStatus.replaceChildren(document.createTextNode(message), link);
        document.dispatchEvent(new Event("benchmark:published"));
      }
      await Promise.all([refreshPublic(posted.entries?.[0]?.id || posted.id), historyView.refresh()]);
      if (minePanel.open) void refreshMine();
      if (adminPanel.open) void refreshAdmin();
    } catch (error) {
      publishStatus.textContent = error.message;
    } finally {
      publishing = false;
      if (config.account_runs_supported) historyView.publishing(false);
      get("leaderboard-signout").disabled = false;
      updatePublicationForm();
    }
  });

  minePanel.addEventListener("toggle", () => { if (minePanel.open && account) void refreshMine(); });
  adminPanel.addEventListener("toggle", () => { if (adminPanel.open && account?.is_admin) void refreshAdmin(); });

  async function changeEntry(event, moderator) {
    const button = event.target.closest("button[data-entry]");
    if (!button) return;
    const {entry, action} = button.dataset;
    if (moderator && action === "edit") {
      const record = adminEntries.get(entry);
      if (!record || editForm.querySelector("[type=submit]").disabled) return;
      editingId = entry;
      for (const field of editFields.querySelectorAll("[name]")) field.value = record.metadata[field.name] ?? "";
      editForm.elements.public_contact.value = record.metadata.contact_email || record.metadata.contact_url || "";
      editStatus.textContent = "";
      editDialog.showModal();
      return;
    }
    const status = get(moderator ? "leaderboard-admin-status" : "leaderboard-mine-status");
    const path = moderator ? `/admin/entries/${entry}/visibility` : `/leaderboard/${entry}/withdraw`;
    button.disabled = true;
    try {
      await api(path, {body: moderator ? {action} : {}, authenticated: true});
      await Promise.all([refreshPublic(), historyView.refresh(), moderator ? refreshAdmin() : refreshMine()]);
      status.textContent = moderator ? `Result ${action === "hide" ? "hidden" : "restored"}.` : "Result withdrawn.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }
  get("leaderboard-admin-body").addEventListener("click", (event) => changeEntry(event, true));
  get("leaderboard-mine-list").addEventListener("click", (event) => changeEntry(event, false));

  function updateBanDuration() {
    const field = get("leaderboard-ban-days");
    field.hidden = get("leaderboard-ban-action").value !== "temporary";
    field.querySelector("input").disabled = field.hidden;
  }

  get("leaderboard-ban-action").addEventListener("change", updateBanDuration);
  banForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(banForm));
    const {account: id, action, duration_days, reason} = values;
    const status = get("leaderboard-admin-status");
    const button = banForm.querySelector("button");
    button.disabled = true;
    try {
      const body = {action: action === "unban" ? "unban" : "ban", reason,
        duration_days: action === "temporary" ? Number(duration_days) : null};
      const response = await api(`/admin/accounts/${id}/ban`, {body, authenticated: true});
      await refreshAdmin();
      status.textContent = response.ban ? "Account blocked from publishing." : "Publishing ban lifted.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
})();
