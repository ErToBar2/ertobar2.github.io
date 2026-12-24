/* Account-owned submissions. Public run IDs are labels, never authorization. */
window.createSubmissionHistory = ({api, get, node, percentage, review, changed}) => {
  const panel = get("run-history");
  const status = get("run-status");
  const table = get("run-rows");
  const pick = get("run-destination");
  const sort = get("run-sort");
  const direction = get("run-direction");
  const fields = get("benchmark-publish-form").querySelector(".board-fields");
  const date = new Intl.DateTimeFormat("en-GB", {day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit"});
  let runs = [];
  let sortKey = "updated";
  let descending = true;
  let request = 0;
  let selection = "";
  let scores;
  let scoring = false;
  let publishing = false;
  let loading = false;
  let loaded = false;
  let reviewing = false;

  const shortId = run => run.run_id.slice(0, 12);
  const title = run => run.metadata.model_name || run.label || "Untitled run";
  const name = run => [title(run), run.metadata.model_version].filter(Boolean).join(" · ");
  const missing = run => run.scores[0].score.track === "3d" ? "2D" : "3D";
  const trackScore = (run, key) => run.scores.find(item => item.score.track === key)?.score.dice;
  const compatible = run => run.attach_to && (!scores?.length || (scores.length === 1 &&
    scores[0].report.track !== run.scores[0].score.track));
  const selected = () => runs.find(run => compatible(run) && run.attach_to === selection);
  const ready = () => !reviewing && loaded && !loading && (!scores?.length || Boolean(pick.value));
  const value = run => {
    switch (sortKey) {
      case "updated": return Date.parse(run.updated_at);
      case "name": return name(run);
      case "id": return run.run_id;
      case "status": return run.status;
      default: return trackScore(run, sortKey);
    }
  };

  function sorted() {
    return [...runs].sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      const left = value(a), right = value(b);
      if (left == null || right == null) return Number(left == null) - Number(right == null);
      const cmp = typeof left === "number" ? left - right :
        left.localeCompare(right, "en", {numeric: true, sensitivity: "base"});
      return (descending ? -cmp : cmp) || Date.parse(b.updated_at) - Date.parse(a.updated_at);
    });
  }

  function choose(key) {
    selection = key;
    render();
    changed();
  }

  function action(label, run, handler) {
    const button = node("button", label);
    button.type = "button";
    button.className = "board-button";
    button.setAttribute("aria-label", label + " · " + name(run) + " · " + shortId(run));
    button.disabled = publishing || reviewing;
    button.addEventListener("click", handler);
    return button;
  }

  function rowFor(run) {
    const row = node("tr");
    row.className = !run.active ? "run-inactive" : selection && selection === run.attach_to ? "run-selected" : "";
    const cell = (label, text) => {
      const td = node("td", text);
      td.dataset.label = label;
      row.append(td);
      return td;
    };
    const model = cell("Model", title(run));
    if (run.metadata.model_version) model.append(node("small", run.metadata.model_version));
    const code = node("code", shortId(run));
    code.title = run.run_id;
    cell("Run ID").append(code);
    const time = node("time", date.format(new Date(run.updated_at)));
    time.dateTime = run.updated_at;
    time.title = new Date(run.updated_at).toUTCString();
    cell("Updated").append(time);
    const state = node("span", run.status.includes(" / ") ? run.scores.map(item =>
      (item.score.track === "3d" ? "3D " : "2D ") + item.status).join(" · ") : run.status);
    state.className = "run-state " + (!run.active ? "inactive" : run.status);
    cell("Status").append(state);
    for (const [key, label] of [["2d-test", "2D Dice"], ["3d", "3D Dice"]]) {
      const score = trackScore(run, key);
      cell(label, score == null ? "—" : percentage.format(score));
    }
    const actions = node("div");
    if (compatible(run)) {
      const current = selection === run.attach_to;
      const btn = action(current ? "Selected" : "Add " + missing(run), run, () => {
        choose(current ? "" : run.attach_to);
        const destination = scores?.length ? pick : get("benchmark-dropzone");
        destination.scrollIntoView({block: "center"});
        destination.focus({preventScroll: true});
      });
      btn.setAttribute("aria-pressed", String(current));
      actions.append(btn);
    }
    if (run.active && run.status === "private") {
      const btn = action("Review", run, () => resume(run));
      btn.disabled ||= scoring;
      actions.append(btn);
    }
    if (!actions.childElementCount) {
      actions.append(node("small", !run.active ? "Inactive" : run.scores.length > 1 ? "Complete" :
        run.attach_to ? "Same track" : "Paired"));
    }
    cell("Actions").append(actions);
    return row;
  }

  function displayChoice() {
    const match = selected();
    const available = runs.filter(compatible);
    const invalid = selection && selection !== "new" && !match;
    const needsChoice = invalid || (!selection && available.length);
    pick.replaceChildren();
    if (needsChoice) pick.add(new Option("Choose a run or start a new one", ""));
    for (const run of available) {
      pick.add(new Option("Add " + missing(run) + " to " + name(run) + " · " + shortId(run) +
        " (" + run.status + ")", run.attach_to));
    }
    pick.add(new Option("Start a new run", "new"));
    pick.value = match ? selection : needsChoice ? "" : "new";
    const show = Boolean(scores?.length && (available.length || invalid));
    get("run-destination-label").hidden = !show;
    pick.disabled = !show || publishing || !loaded || loading;
    get("run-selection").hidden = !(match || invalid);
    get("run-new").disabled = publishing;
    get("run-plan").textContent = match ? "Adding " + missing(match) + " to " + name(match) +
      " · " + shortId(match) + " when you publish." : invalid ?
      "This run cannot accept the selected track. Choose another row or start a new run." : "";
    const isPublic = match?.status === "published";
    fields.hidden = isPublic;
    for (const field of fields.querySelectorAll("[name]")) field.disabled = isPublic;
    get("benchmark-publish-note").hidden = isPublic;
    const explain = get("run-explanation");
    explain.textContent = !loaded ? "Load your submissions before publishing." : invalid ?
      "The selected run is unavailable or already contains this track. Choose a different row." : isPublic ?
      "The original score and model details for " + name(match) + " will stay on the same row. Only the missing track will be added." :
      match ? "Publishing will make both private scores public together on one row." :
      show && !pick.value ? "Select an existing row to add the missing track, or choose a new run." : "";
    explain.hidden = !explain.textContent;
  }

  function render() {
    get("run-count").textContent = runs.length ? "(" + runs.length + ")" : "";
    get("run-list").hidden = get("run-intro").hidden = !runs.length;
    get("run-signout").disabled = publishing || scoring;
    get("run-reload").disabled = loading || reviewing || publishing;
    for (const button of panel.querySelectorAll("button[data-sort]")) {
      const th = button.parentElement;
      if (button.dataset.sort === sortKey) th.setAttribute("aria-sort", descending ? "descending" : "ascending");
      else th.removeAttribute("aria-sort");
    }
    sort.value = sortKey;
    direction.textContent = (sortKey === "updated" ? ["Oldest first", "Newest first"] :
      ["2d-test", "3d"].includes(sortKey) ? ["Low to high", "High to low"] : ["A to Z", "Z to A"])[Number(descending)];
    table.replaceChildren(...sorted().map(rowFor));
    displayChoice();
  }

  function sortBy(key) {
    descending = key === sortKey ? !descending : ["updated", "2d-test", "3d"].includes(key);
    sortKey = key;
    render();
  }

  async function refresh() {
    if (panel.hidden) return;
    const id = ++request;
    loading = true;
    status.textContent = "Loading your submissions…";
    render();
    changed(false);
    try {
      const result = await api("/leaderboard/runs", {authenticated: true});
      if (id !== request) return;
      runs = result;
      loaded = true;
      status.textContent = runs.length ? "" : "No submissions yet. Your first score will appear here.";
    } catch (error) {
      if (id !== request) return;
      loaded = false;
      status.textContent = error.message + " Use Refresh to try again.";
    } finally {
      if (id === request) {
        loading = false;
        render();
        changed(false);
      }
    }
  }

  async function resume(run) {
    if (scoring || publishing || reviewing) return;
    const form = get("benchmark-publish-form");
    const unsaved = !form.hidden && [...form.querySelectorAll(".board-fields [name]")].some(
      field => !field.disabled && field.value && field.value !== "private");
    if (unsaved && !confirm("Open this score and discard the unsaved form details? Your scores will stay in My submissions.")) return;
    const id = request;
    reviewing = true;
    render();
    status.textContent = "Opening private scores…";
    try {
      const saved = await api("/leaderboard/runs/" + run.scores[0].id + "/resume", {authenticated: true, body: {}});
      if (id !== request || scoring) return;
      status.textContent = "";
      if (selection === run.attach_to || !selection || selection === "new") selection = "";
      review(saved);
    } catch (error) {
      if (id === request) status.textContent = error.message;
    } finally {
      reviewing = false;
      render();
      changed();
    }
  }

  for (const button of panel.querySelectorAll("button[data-sort]")) {
    button.addEventListener("click", () => sortBy(button.dataset.sort));
  }
  direction.addEventListener("click", () => sortBy(sortKey));
  sort.addEventListener("change", () => sortBy(sort.value));
  get("run-reload").addEventListener("click", refresh);
  get("run-new").addEventListener("click", () => choose("new"));
  get("run-signout").addEventListener("click", () => get("leaderboard-signout").click());
  pick.addEventListener("change", () => choose(pick.value));
  return {
    selected, ready, refresh,
    setAccount(account) {
      request++;
      runs = [];
      scores = undefined;
      selection = "";
      loaded = loading = false;
      status.textContent = "";
      panel.hidden = !account;
      get("benchmark-login").hidden = Boolean(account);
      get("run-account").textContent = account ? "@" + account.login : "";
      render();
      if (account) void refresh();
    },
    setScores(items) { scores = items; render(); },
    setBusy(busy) { scoring = busy; render(); },
    publishing(value) { publishing = value; render(); },
    reset() { selection = ""; scores = undefined; render(); }
  };
};
