/* Account-owned submissions. Public run IDs are labels, never authorization. */
window.createSubmissionHistory = ({api, get, node, percentage, review, changed, canMerge = () => false, merged}) => {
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

  // Pairing public records is separate from uploading a missing track.
  const mergeHint = node("span", " Already published both separately? Choose Merge to put them on one row.");
  mergeHint.hidden = true;
  get("run-intro").append(mergeHint);
  let mergeDialog;
  let candidates = [];
  const track = run => run.scores[0].score.track;
  const dimension = run => track(run) === "3d" ? "3D" : "2D";
  const dice = run => percentage.format(run.scores[0].score.dice);
  const eligible = run => run.active && run.status === "published" && run.attach_to &&
    run.merge_revision && run.scores.length === 1 && ["2d-test", "3d"].includes(track(run));

  function openMerge(source) {
    if (mergeDialog || !loaded || loading || scoring || publishing || reviewing || !canMerge()) return;
    const matches = candidates.filter(other => track(other) !== track(source));
    if (!matches.length) return;
    const dialog = node("dialog");
    mergeDialog = dialog;
    dialog.id = "run-merge";
    dialog.setAttribute("aria-labelledby", "merge-title");
    dialog.setAttribute("aria-describedby", "merge-note");
    // All user-provided data is added below as text, never in markup.
    dialog.innerHTML = `
      <h2 id="merge-title">Merge published runs</h2>
      <p id="merge-note">Only merge scores from the same model run. Both scores, ranks and publication dates stay unchanged. This merge is permanent.</p>
      <label id="merge-label" for="merge-counterpart"></label>
      <select id="merge-counterpart" autofocus></select>
      <fieldset id="merge-choices"><legend>Which run ID and public details should both scores use?</legend>
        <div id="merge-options"></div>
      </fieldset>
      <details id="merge-differences" hidden><summary></summary><dl></dl></details>
      <div id="merge-preview" aria-live="polite"></div>
      <p id="merge-error" role="alert"></p>
      <div class="merge-actions">
        <button type="button" class="board-button" id="merge-cancel">Cancel</button>
        <button type="button" class="dialog-done" id="merge-confirm" disabled>Merge into one row</button>
      </div>`;
    panel.append(dialog);
    const select = get("merge-counterpart");
    const options = get("merge-options");
    const differences = get("merge-differences");
    const preview = get("merge-preview");
    const submit = get("merge-confirm");
    const cancel = get("merge-cancel");
    const error = get("merge-error");
    const selectedOther = () => matches.find(run => run.attach_to === select.value);
    const keepSource = () => options.querySelector("input:checked").value === source.attach_to;
    const labels = {
      model_name: "Model", model_version: "Version", display_name: "Submitter", affiliation: "Affiliation",
      architecture: "Architecture and training", availability: "Availability", code_url: "Code",
      weights_url: "Weights", paper_url: "Paper", contact_url: "Contact URL", contact_email: "Contact email"
    };
    let saving = false;
    get("merge-label").textContent = "Choose the published " + missing(source) + " run to merge with " +
      name(source) + " · " + shortId(source);
    select.add(new Option("Select a " + missing(source) + " run", ""));
    for (const other of matches) {
      select.add(new Option(name(other) + " · " + shortId(other) + " · " + dice(other) +
        " Dice · " + date.format(new Date(other.updated_at)), other.attach_to));
    }
    if (matches.length === 1) select.selectedIndex = 1;

    function updatePreview() {
      const other = selectedOther();
      preview.hidden = !other;
      if (!other) return;
      const keep = keepSource() ? source : other;
      const ordered = track(source) === "2d-test" ? [source, other] : [other, source];
      preview.replaceChildren(node("strong", name(keep) + " · " + shortId(keep)),
        node("span", keep.metadata.display_name),
        node("span", ordered.map(run => dimension(run) + " Dice " + dice(run)).join("  ·  ")));
    }

    function compare() {
      const other = selectedOther();
      submit.disabled = !other;
      get("merge-choices").hidden = !other;
      options.replaceChildren();
      differences.hidden = true;
      differences.open = false;
      if (other) {
        const pair = track(source) === "2d-test" ? [source, other] : [other, source];
        for (const run of pair) {
          const label = node("label");
          const radio = node("input");
          radio.type = "radio";
          radio.name = "merge-keep";
          radio.value = run.attach_to;
          radio.checked = run === source;
          radio.addEventListener("change", updatePreview);
          const details = node("span");
          details.append(node("strong", dimension(run) + " · " + dice(run) + " Dice"),
            node("b", name(run)), node("span", run.metadata.display_name),
            node("code", shortId(run)), node("small", date.format(new Date(run.updated_at))));
          label.append(radio, details);
          options.append(label);
        }
        const list = differences.querySelector("dl");
        list.replaceChildren();
        const diff = Object.keys(labels).filter(key => (source.metadata[key] || "") !== (other.metadata[key] || ""));
        for (const key of diff) {
          const values = node("dd");
          for (const run of pair) values.append(node("span", dimension(run) + " · " + (run.metadata[key] || "None")));
          list.append(node("dt", labels[key]), values);
        }
        differences.hidden = !diff.length;
        differences.querySelector("summary").textContent = "Compare public details (" + diff.length +
          (diff.length === 1 ? " difference)" : " differences)");
      }
      updatePreview();
    }

    select.addEventListener("change", compare);
    compare();
    cancel.addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      if (mergeDialog === dialog) mergeDialog = undefined;
      dialog.remove();
    });
    submit.addEventListener("click", async () => {
      const other = selectedOther();
      if (!other || saving) return;
      const [keep, add] = keepSource() ? [source, other] : [other, source];
      saving = true;
      submit.disabled = cancel.disabled = select.disabled = get("merge-choices").disabled = true;
      submit.textContent = "Merging…";
      let result;
      try {
        result = await api("/leaderboard/merge", {authenticated: true, body: {
          keep_id: keep.attach_to, add_id: add.attach_to, confirm: true,
          keep_revision: keep.merge_revision, add_revision: add.merge_revision
        }});
      } catch (reason) {
        saving = false;
        error.textContent = reason.message + " Close this dialog and refresh your submissions before trying again.";
        cancel.disabled = false;
        cancel.textContent = "Close";
        submit.hidden = true;
        cancel.focus();
        return;
      }
      if (!dialog.open) return;
      dialog.close();
      if ([keep.attach_to, add.attach_to].includes(selection)) selection = "";
      changed();
      const reload = get("run-reload");
      reload.focus({preventScroll: true});
      const refreshed = await Promise.allSettled([refresh(), merged(result)]);
      if (panel.hidden || !loaded) return;
      status.textContent = "Merged both scores into run " + shortId(keep) + ". ";
      if (refreshed[1].status === "rejected") {
        status.append("Reload the page for the updated leaderboard.");
      } else {
        const link = node("a", "View leaderboard");
        link.href = "#leaderboard";
        status.append(link);
      }
    });
    dialog.showModal();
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
    if (eligible(run) && !mergeHint.hidden) {
      const btn = action("Merge", run, () => openMerge(run));
      btn.disabled ||= scoring || loading || !loaded;
      btn.setAttribute("aria-haspopup", "dialog");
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
    candidates = canMerge() ? runs.filter(eligible) : [];
    mergeHint.hidden = new Set(candidates.map(track)).size !== 2;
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
      mergeDialog?.close();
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
