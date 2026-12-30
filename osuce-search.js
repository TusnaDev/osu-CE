/* osu!CE — búsqueda y descarga automática de beatmaps. */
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
    if (downloadBusy) {
      setMessage("Ya hay una descarga en curso. Espera a que termine.");
      return;
    }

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
    selectedBox.textContent = `Seleccionaste ${chosen.artist} – ${chosen.title} [${chosen.version}]. Preparando descarga…`;

    document.querySelectorAll("#osuSearchResults button[data-beatmap-id]").forEach(buttonNode => {
      const isSelected = Number(buttonNode.dataset.beatmapId) === selectedId;
      buttonNode.textContent = isSelected ? "Descargando…" : "Seleccionar";
      buttonNode.classList.toggle("on", isSelected);
      buttonNode.disabled = isSelected;
    });

    // Seleccionar una dificultad inicia automáticamente descarga, importación
    // en IndexedDB y conversión. No hay un segundo botón que pulsar.
    void downloadAndConvert(chosen, button);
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

  let downloadBusy = false;

  function readOsuMetadata(text) {
    const metadata = Object.create(null);
    let inMetadata = false;
    for (const rawLine of String(text || "").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("[") && line.endsWith("]")) {
        inMetadata = line === "[Metadata]";
        continue;
      }
      if (!inMetadata) continue;
      const separator = line.indexOf(":");
      if (separator <= 0) continue;
      const key = line.slice(0, separator).trim();
      if (["BeatmapID", "BeatmapSetID", "Title", "Artist", "Version"].includes(key)) {
        metadata[key] = line.slice(separator + 1).trim();
      }
    }
    return metadata;
  }

  function downloadUrl(beatmapsetId) {
    return new URL(`/download/${encodeURIComponent(beatmapsetId)}`, WORKER_BASE);
  }

  async function downloadAndConvert(chosen, button) {
    if (downloadBusy) return;
    if (!WORKER_BASE) {
      setMessage("Falta configurar la URL del Cloudflare Worker.");
      return;
    }
    if (!chosen || !Number.isSafeInteger(Number(chosen.beatmapsetId)) ||
        !Number.isSafeInteger(Number(chosen.beatmapId))) {
      setMessage("No hay una dificultad válida seleccionada.");
      return;
    }

    // Estas funciones pertenecen al código original de osu!CE. Si no existen,
    // no intentamos simular la conversión ni modificamos la biblioteca.
    if (typeof importOsz !== "function" || typeof assignNames !== "function" ||
        typeof all !== "function" || typeof render !== "function" ||
        typeof download8xv !== "function") {
      setMessage("No se detectó el importador/conversor original de osu!CE. No se modificó la biblioteca.");
      return;
    }

    downloadBusy = true;
    const previousText = button.textContent;
    button.disabled = true;
    button.textContent = "Descargando mapa…";
    setMessage(`Descargando el conjunto ${chosen.beatmapsetId} sin vídeo…`);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120000);
    try {
      if (typeof booted !== "undefined") await booted;

      const response = await fetch(downloadUrl(chosen.beatmapsetId), {
        method: "GET",
        headers: { Accept: "application/x-osu-beatmap-archive, application/octet-stream" },
        cache: "no-store",
        signal: controller.signal
      });

      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        const reason = detail && (detail.error || detail.message);
        throw new Error(reason || `El servidor de descarga respondió HTTP ${response.status}.`);
      }

      button.textContent = "Importando…";
      selectedBox.textContent = `Descarga recibida para ${chosen.title} [${chosen.version}]. Importando el mapa en la Biblioteca…`;
      const archive = await response.blob();
      if (archive.size < 22) throw new Error("El servidor devolvió un archivo vacío o incompleto.");

      const signature = new Uint8Array(await archive.slice(0, 4).arrayBuffer());
      if (signature[0] !== 0x50 || signature[1] !== 0x4b) {
        throw new Error("La respuesta no parece ser un archivo ZIP/OSZ válido.");
      }

      const file = new File([archive], `osu-${chosen.beatmapsetId}.osz`, {
        type: "application/octet-stream",
        lastModified: Date.now()
      });

      setMessage("Mapa recibido en memoria. Importando sus dificultades y audio en la Biblioteca…");
      selectedBox.textContent = `Importando ${chosen.title} [${chosen.version}] y su audio en la Biblioteca…`;
      const importResult = await importOsz(file);
      await assignNames();
      await render();

      const maps = await all("maps");
      let record = null;
      for (const candidate of maps) {
        if (!candidate || !candidate.osu) continue;
        const metadata = readOsuMetadata(candidate.osu);
        if (Number(metadata.BeatmapID) === Number(chosen.beatmapId) &&
            Number(metadata.BeatmapSetID) === Number(chosen.beatmapsetId)) {
          record = candidate;
          break;
        }
      }

      // Compatibilidad con archivos .osu antiguos que no incluyan ambos IDs:
      // solo usamos esta coincidencia si es única dentro del set.
      if (!record) {
        const candidates = maps.filter(candidate => {
          if (!candidate || !candidate.osu) return false;
          const metadata = readOsuMetadata(candidate.osu);
          return Number(metadata.BeatmapSetID) === Number(chosen.beatmapsetId) &&
            metadata.Version === chosen.version &&
            metadata.Title === chosen.title &&
            metadata.Artist === chosen.artist;
        });
        if (candidates.length === 1) record = candidates[0];
      }

      if (!record) {
        setMessage(`El mapa se importó a Biblioteca (${importResult}), pero no pude identificar con seguridad la dificultad ${chosen.version}. No generé un .8xv incorrecto.`);
        return;
      }
      if (Number(record.mode || 0) !== 0) {
        setMessage("La dificultad descargada no es osu!standard. Se importó a Biblioteca, pero no se convirtió.");
        return;
      }
      if (!record.appvar) {
        setMessage("El mapa se importó, pero su nombre de AppVar está en conflicto con otro mapa. Revisa Biblioteca antes de convertir.");
        return;
      }

      // Validar que el conversor pueda leer la dificultad antes de iniciar
      // la descarga de salida. No se cambia ninguna función del conversor.
      // Preflight completo: build() valida límites y estructura sin modificar
      // el conversor. download8xv() conserva el flujo original de descarga.
      if (typeof converted !== "function" || typeof build !== "function") {
        throw new Error("No se encontraron las funciones originales de conversión.");
      }
      const parsed = converted(record);
      if (!parsed || !Array.isArray(parsed.objs) || parsed.objs.length === 0) {
        throw new Error("El conversor no pudo leer objetos de esta dificultad.");
      }
      const previewBytes = build(parsed, record.appvar);
      if (!(previewBytes instanceof Uint8Array) || previewBytes.length < 100) {
        throw new Error("El conversor no generó un archivo .8xv válido.");
      }

      download8xv(record);
      setMessage(`¡Listo! ${chosen.artist} – ${chosen.title} [${chosen.version}] se importó y se envió a conversión. Se está descargando ${record.appvar}.8xv.`);
      button.textContent = "Añadido";
      button.disabled = true;
      selectedBox.textContent = `${chosen.artist} – ${chosen.title} [${chosen.version}] se convirtió correctamente y ya está en la Biblioteca.`;
      // Abrir Biblioteca para que el usuario vea inmediatamente el mapa importado.
      if (typeof tab === "function") tab("lib");
      if (typeof say === "function") say(`${chosen.title} [${chosen.version}] añadido a Biblioteca. Se generó ${record.appvar}.8xv.`);
    } catch (error) {
      if (error && error.name === "AbortError") {
        setMessage("La descarga tardó demasiado y se canceló. Puedes intentarlo otra vez.");
      } else {
        setMessage(`No se pudo descargar o convertir: ${error && error.message ? error.message : String(error)}`);
      }
    } finally {
      clearTimeout(timeoutId);
      downloadBusy = false;
      if (button.isConnected && button.textContent !== "Añadido") {
        button.disabled = false;
        button.textContent = previousText;
      }
      if (button.textContent !== "Añadido") {
        document.querySelectorAll("#osuSearchResults button[data-beatmap-id]").forEach(buttonNode => {
          buttonNode.disabled = false;
          if (Number(buttonNode.dataset.beatmapId) === selectedId) {
            buttonNode.textContent = "Reintentar";
          }
        });
      }
    }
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
      selectedBox.replaceChildren();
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
