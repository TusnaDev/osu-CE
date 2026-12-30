/* osu!CE — búsqueda sencilla de beatmaps. No importa ni modifica mapas. */
(() => {
  "use strict";

  const WORKER_BASE = String(window.OSUCE_SEARCH_WORKER_URL || "").trim().replace(/\/+$/, "");
  const $ = (id) => document.getElementById(id);
  const queryInput = $("osuSearchQuery");
  const searchButton = $("osuSearchButton");
  const moreButton = $("osuSearchMore");
  const message = $("osuSearchMessage");
  const results = $("osuSearchResults");
  const selectedBox = $("osuSearchSelected");

  if (![queryInput, searchButton, moreButton, message, results, selectedBox].every(Boolean)) {
    console.error("osu!CE Search: faltan elementos HTML de la pestaña Buscar.");
    return;
  }

  let cursor = null;
  let busy = false;
  let activeController = null;
  let selectedId = null;

  const asText = value => value == null ? "" : String(value);
  const numberText = value => {
    const n = Number(value);
    return Number.isFinite(n) ? n.toFixed(2) : "—";
  };

  function setMessage(value) {
    message.textContent = value;
  }

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function workerSearchUrl(query, nextCursor) {
    const url = new URL("/search", WORKER_BASE);
    url.searchParams.set("q", query);
    if (nextCursor) url.searchParams.set("cursor_string", nextCursor);
    return url;
  }

  function isStandardBeatmap(beatmap) {
    const mode = String(beatmap.mode ?? "").toLowerCase();
    return mode === "osu" || Number(beatmap.mode_int) === 0;
  }

  function selectDifficulty(set, beatmap, button) {
    const chosen = {
      beatmapsetId: Number(set.id),
      beatmapId: Number(beatmap.id),
      title: asText(set.title),
      artist: asText(set.artist),
      creator: asText(set.creator),
      version: asText(beatmap.version),
      mode: isStandardBeatmap(beatmap) ? 0 : null,
      difficultyRating: Number(beatmap.difficulty_rating) || 0,
      url: `https://osu.ppy.sh/beatmaps/${encodeURIComponent(beatmap.id)}`
    };

    selectedId = chosen.beatmapId;
    window.OSUCE_SELECTED_BEATMAP = chosen;
    selectedBox.hidden = false;
    selectedBox.textContent = `Dificultad seleccionada: ${chosen.artist} – ${chosen.title} [${chosen.version}] · ID ${chosen.beatmapId}. La conversión todavía no se inicia desde esta pestaña.`;

    document.querySelectorAll("#osuSearchResults button[data-beatmap-id]").forEach(buttonNode => {
      const isSelected = Number(buttonNode.dataset.beatmapId) === selectedId;
      buttonNode.textContent = isSelected ? "Seleccionado" : "Seleccionar";
      buttonNode.classList.toggle("on", isSelected);
    });
  }

  function renderSet(set) {
    const item = element("li", "osuce-search-result");
    const cover = element("img", "osuce-search-cover");
    cover.alt = `Portada de ${asText(set.title)}`;
    cover.loading = "lazy";
    cover.decoding = "async";
    cover.referrerPolicy = "no-referrer";
    const covers = set.covers || {};
    const coverUrl = covers.list || covers.card || covers.cover || covers.slimcover || "";
    if (coverUrl) cover.src = coverUrl;
    else cover.hidden = true;

    const main = element("div", "osuce-search-main");
    main.append(element("div", "osuce-search-title", `${asText(set.artist)} – ${asText(set.title)}`));

    const beatmaps = Array.isArray(set.beatmaps) ? set.beatmaps : [];
    const standard = beatmaps.filter(isStandardBeatmap);
    const status = asText(set.status).replace(/_/g, " ") || "estado desconocido";
    main.append(element("div", "osuce-search-meta", `Mapper: ${asText(set.creator) || "Desconocido"} · ${status} · ${standard.length} dificultad(es) Standard`));

    const open = element("a", "osuce-search-meta osuce-search-link", "Ver en osu.ppy.sh");
    open.href = `https://osu.ppy.sh/beatmapsets/${encodeURIComponent(set.id)}`;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.style.display = "inline-block";
    open.style.marginTop = "4px";
    main.append(open);

    const diffs = element("div", "osuce-search-diffs");
    if (standard.length === 0) {
      diffs.append(element("span", "osuce-search-meta", "Este conjunto no contiene dificultades osu!standard compatibles."));
    } else {
      for (const beatmap of standard) {
        const chip = element("span", "osuce-search-diff");
        const link = element("a", "osuce-search-link", `${asText(beatmap.version) || "Dificultad"} · ★${numberText(beatmap.difficulty_rating)}`);
        link.href = `https://osu.ppy.sh/beatmaps/${encodeURIComponent(beatmap.id)}`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        const choose = element("button", "", "Seleccionar");
        choose.type = "button";
        choose.dataset.beatmapId = String(beatmap.id);
        choose.addEventListener("click", () => selectDifficulty(set, beatmap, choose));
        chip.append(link, choose);
        diffs.append(chip);
      }
    }

    main.append(diffs);
    item.append(cover, main);
    return item;
  }

  async function search({ append = false } = {}) {
    const query = queryInput.value.trim();
    if (!query) {
      setMessage("Escribe una canción, artista o mapper.");
      queryInput.focus();
      return;
    }
    if (!WORKER_BASE) {
      setMessage("Falta configurar la URL real del Cloudflare Worker en osuce-search-config.js.");
      return;
    }
    if (busy) return;

    if (!append) {
      cursor = null;
      selectedId = null;
      window.OSUCE_SELECTED_BEATMAP = null;
      selectedBox.hidden = true;
      selectedBox.textContent = "";
      results.replaceChildren();
    }

    busy = true;
    searchButton.disabled = true;
    moreButton.disabled = true;
    setMessage(append ? "Cargando más resultados…" : "Buscando en el catálogo de osu!…");
    if (activeController) activeController.abort();
    activeController = new AbortController();

    try {
      const url = workerSearchUrl(query, append ? cursor : null);
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: activeController.signal,
        cache: "no-store"
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const detail = payload && (payload.error || payload.message);
        throw new Error(detail || `El servidor respondió HTTP ${response.status}.`);
      }
      if (!payload || !Array.isArray(payload.beatmapsets)) {
        throw new Error("osu! devolvió una respuesta inesperada: no existe beatmapsets.");
      }

      const sets = payload.beatmapsets;
      for (const set of sets) results.append(renderSet(set));
      if (!append && sets.length === 0) {
        results.append(element("li", "osuce-search-empty", "No se encontraron mapas. Prueba otro nombre."));
      }

      cursor = payload.cursor_string || null;
      moreButton.hidden = !cursor || sets.length === 0;
      setMessage(sets.length
        ? `${sets.length} conjunto(s) encontrado(s). Elige una dificultad Standard.`
        : (append ? "No hay más resultados." : "No se encontraron mapas."));
    } catch (error) {
      if (error.name === "AbortError") return;
      setMessage(`No se pudo buscar: ${error.message}`);
    } finally {
      busy = false;
      searchButton.disabled = false;
      moreButton.disabled = false;
    }
  }

  searchButton.addEventListener("click", () => search());
  queryInput.addEventListener("keydown", event => {
    if (event.key === "Enter") search();
  });
  moreButton.addEventListener("click", () => search({ append: true }));
})();
