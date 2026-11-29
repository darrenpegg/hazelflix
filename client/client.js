// lsp's runtime in JavaScript (decision 0042, docs/script/javascript.md): what lsp --js puts before a program. Its
// values: numbers (exact and real alike: what prints a real as one is the compiler's types), strings, #t and #f as
// booleans, '() as null, pairs, interned symbols and characters, vectors as arrays, maps as Maps. Vectors and maps
// are values: vector-set and map-set make new ones.
"use strict";

class Pair {
    constructor(car, cdr) { this.car = car; this.cdr = cdr; }
}
class Sym {
    constructor(name) { this.name = name; }
}
class Char {
    constructor(code) { this.code = code; }
}
const $symbols = new Map();
function $sym(name) {
    let s = $symbols.get(name);
    if (!s) { s = new Sym(name); $symbols.set(name, s); }
    return s;
}
// records (docs/script/language.md#records): a type's descriptor, id|name|fields|ancestors, the compiler's string
// constant (a field name, name:type, or name@bit:width with s or u for a bit field), read once; a record its type and
// its fields' values in order, a bit field's as the exact it holds
const $recordTypes = new Map();
function $recordType(descriptor) {
    let t = $recordTypes.get(descriptor);
    if (t) return t;
    const [id, name, fields, ancestors] = descriptor.split("|");
    t = { id, name, fields: [], values: [], ancestors: ancestors ? ancestors.split(" ").filter((a) => a) : [] };
    for (const token of (fields || "").split(" ").filter((f) => f)) {
        const at = token.indexOf("@");
        if (at >= 0) {
            const m = /^(\d+):(\d+)([su])$/.exec(token.slice(at + 1));
            t.fields.push({ name: token.slice(0, at), bit: Number(m[1]), width: Number(m[2]), signed: m[3] === "s" });
        } else {
            const colon = token.indexOf(":");
            t.fields.push({ name: colon >= 0 ? token.slice(0, colon) : token, type: colon >= 0 ? token.slice(colon + 1) : "" });
            t.values.push(t.fields.length - 1);
        }
    }
    $recordTypes.set(descriptor, t);
    return t;
}
class LRecord {
    constructor(type, fields) { this.type = type; this.fields = fields; }
}
function $recordIs(value, descriptor) {
    if (!(value instanceof LRecord)) return false;
    const id = descriptor.slice(0, 16);
    return value.type.id === id || value.type.ancestors.includes(id);
}
// a bit field's value: an exact that fits, never cut down
function $bits(field, value) {
    if (!Number.isInteger(value)) $trap("wrong type: a bit field takes an exact");
    const low = field.signed ? -(2 ** (field.width - 1)) : 0;
    const high = field.signed ? 2 ** (field.width - 1) - 1 : 2 ** field.width - 1;
    if (value < low || value > high) $trap("overflow: " + field.name + " takes " + field.width + " bits");
    return value;
}

class LspError extends Error {}

function $trap(why) { throw new LspError(why); }
function $theReal(x) { return typeof x === "number" ? x : $trap("wrong type: not a real"); }
// the boxed types' (#1175)
function $theString(x) { return typeof x === "string" ? x : $trap("wrong type: not a string"); }
function $theList(x) { return x === null || x instanceof Pair ? x : $trap("wrong type: not a list"); }
function $theVector(x) { return Array.isArray(x) ? x : $trap("wrong type: not a vector"); }
function $theMap(x) { return x instanceof Map ? x : $trap("wrong type: not a map"); }
// exact's trap, made once: the backend throws it from a statement of its own ahead of the one the exact is in, which
// V8 keeps fast in a loop where a call there (even one never made) costs it the loop's unboxed reals (#1073)
const $notInteger = new LspError("wrong type: not an integer");
function $pair(x) { return x instanceof Pair ? x : $trap("wrong type: not a pair"); }

function $list(...items) {
    let l = null;
    for (let i = items.length - 1; i >= 0; i--) l = new Pair(items[i], l);
    return l;
}
// (list a b c) as the VM makes it, its last argument first: given in reverse
function $listFromEnd(...items) {
    let l = null;
    for (const item of items) l = new Pair(item, l);
    return l;
}
function $toArray(l) {
    const out = [];
    for (; l instanceof Pair; l = l.cdr) out.push(l.car);
    return out;
}

// numbers as lsp writes them: a real always with a point (2.0), an exact as an integer
function $realText(x) {
    if (Number.isInteger(x) && Math.abs(x) < 1e21) return x.toFixed(1);
    return String(x);
}
function $numberText(x) { return String(x); }
// to digits places, as C's printf("%.*f") writes it: a tie (0.125 to 2) to the even digit
function $fixedText(x, digits) {
    const scaled = x * 10 ** digits;
    if (Number.isFinite(scaled) && Number.isInteger(scaled * 2) && !Number.isInteger(scaled)) {
        const down = Math.floor(scaled);
        const even = down % 2 === 0 ? down : down + 1;
        return (even / 10 ** digits).toFixed(digits);
    }
    return x.toFixed(digits);
}

let $out = "";
// in a page (decision 0061): what's written goes to the console, a line at a time, its bytes read as UTF-8; a line not
// yet ended waits for its end (or the program's)
function $flush(all) {
    let end = $out.lastIndexOf("\n");
    if (all && end < $out.length - 1) end = $out.length;
    if (end < 0) return;
    for (const line of $text($out.slice(0, end)).split("\n")) console.log(line);
    $out = $out.slice(end + ($out[end] === "\n" ? 1 : 0));
}

function $equal(a, b) {
    if (a === b) return true;
    if (a instanceof Pair && b instanceof Pair) return $equal(a.car, b.car) && $equal(a.cdr, b.cdr);
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => $equal(v, b[i]));
    if (a instanceof LRecord && b instanceof LRecord) {
        return a.type.id === b.type.id && a.fields.every((v, i) => $equal(v, b.fields[i]));
    }
    if (a instanceof Map && b instanceof Map) {
        if (a.size !== b.size) return false;
        for (const [k, v] of a) if (!b.has(k) || !$equal(v, b.get(k))) return false;
        return true;
    }
    return false;
}

// the built-ins a program calls as values (passed to another procedure, say), by their lsp names; a call names them
// directly, or is written inline (js_backend.cpp's table says which)
const $B = {};
$B["equal?"] = $equal;
$B["quotient"] = (a, b) => b === 0 ? $trap("division by zero") : Math.trunc(a / b);
$B["remainder"] = (a, b) => b === 0 ? $trap("division by zero") : a % b;
$B["modulo"] = (a, b) => b === 0 ? $trap("division by zero") : ((a % b) + b) % b;
$B["floor"] = Math.floor;
$B["round"] = (x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; };
$B["exact"] = (x) => Number.isInteger(x) ? x : $trap("wrong type: not an integer");
$B["inexact"] = (x) => x;
$B["number?"] = (x) => typeof x === "number";
$B["cons"] = (a, b) => new Pair(a, b);
$B["car"] = (p) => $pair(p).car;
$B["cdr"] = (p) => $pair(p).cdr;
$B["pair?"] = (x) => x instanceof Pair;
$B["null?"] = (x) => x === null;
$B["length"] = (l) => $toArray(l).length;
$B["append"] = (...ls) => { const all = []; for (const l of ls) all.push(...$toArray(l)); return $list(...all); };
$B["reverse"] = (l) => $list(...$toArray(l).reverse());
$B["string?"] = (x) => typeof x === "string";
$B["string-append"] = (...s) => s.join("");
$B["string-length"] = (s) => s.length;
$B["substring"] = (s, a, b) => s.substring(a, b);
$B["string-contains"] = (s, t) => s.indexOf(t);
$B["string-prefix?"] = (p, s) => s.startsWith(p);
$B["string-suffix?"] = (p, s) => s.endsWith(p);
$B["string-split"] = (s, sep) => $list(...s.split(sep));
$B["number->string"] = (x, digits) => digits === undefined ? $numberText(x) : $fixedText(x, digits);
$B["string->number"] = (s) => { const n = Number(s); return s.trim() === "" || Number.isNaN(n) ? false : n; };
$B["byte-ref"] = (s, i) => { if (i < 0 || i >= s.length) $trap("index out of range"); return s.charCodeAt(i); };
$B["vector"] = (...a) => a;
$B["vector?"] = (x) => Array.isArray(x);
$B["vector-length"] = (v) => v.length;
$B["vector-ref"] = (v, i) => i >= 0 && i < v.length ? v[i] : $trap("index out of range");
$B["vector->list"] = (v) => $list(...v);
$B["map-of"] = (...kv) => { const m = new Map(); for (let i = 0; i + 1 < kv.length; i += 2) m.set(kv[i], kv[i + 1]); return m; };
$B["map?"] = (x) => x instanceof Map;
$B["map-ref"] = (m, k, d) => m.has(k) ? m.get(k) : (d === undefined ? $trap("no such key") : d);
$B["map-set"] = (m, k, v) => { const n = new Map(m); n.set(k, v); return n; };
$B["%record-register"] = (d) => { $recordType(d); };
$B["%record-make"] = (d, ...values) => {
    const t = $recordType(d);
    if (values.length !== t.fields.length) $trap("wrong type: " + t.name + " has " + t.fields.length + " fields");
    return new LRecord(t, values.map((v, i) => t.fields[i].bit === undefined ? v : $bits(t.fields[i], v)));
};
$B["%record-ref"] = (d, index, r) => {
    if (!$recordIs(r, d)) $trap("wrong type: not a " + $recordType(d).name);
    const field = r.type.values[index];
    return field === undefined ? $trap("index out of range") : r.fields[field];
};
$B["%record-is"] = (d, v) => $recordIs(v, d);
// lsp's strings are bytes, a JavaScript character each: Node's text is converted at the edges
const $bytes = (text) => { let s = ""; for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b); return s; };
const $text = (bytes) => new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
// JSON as lsp values: objects as maps with string keys, arrays as vectors, null as the symbol null
function $fromJson(j) {
    if (j === null) return $sym("null");
    if (Array.isArray(j)) return j.map($fromJson);
    if (typeof j === "object") { const m = new Map(); for (const k of Object.keys(j)) m.set(k, $fromJson(j[k])); return m; }
    return j;
}
function $toJson(v) {
    if (v instanceof Sym) return v.name === "null" ? null : v.name;
    if (v instanceof Map) { const o = {}; for (const [k, x] of v) o[k instanceof Sym ? k.name : String(k)] = $toJson(x); return o; }
    if (Array.isArray(v)) return v.map($toJson);
    if (v === null || v instanceof Pair) return $toArray(v).map($toJson);
    if (v instanceof Char) return String.fromCodePoint(v.code);
    return v;
}

$B["json-read"] = (text, otherwise) => {
    try { return $fromJson(JSON.parse(text)); } catch (e) { return otherwise === undefined ? $trap("not JSON") : otherwise; }
};
$B["json-write"] = (value) => JSON.stringify($toJson(value));
$B["random-hex"] = (n) => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");
// in a page: the program's setting up; what it set to happen later (events, timers) runs after. A runtime error is the
// console's, and the page goes on
function $run(program) {
    try {
        program();
    } catch (e) {
        $flush(true);
        if (e instanceof LspError) {
            console.error("runtime error: " + e.message);
            return;
        }
        throw e;
    }
    $flush(true);
}

// the build that wrote it (build-info)
const $build = { version: "0.3.2482+70e0efa4.dirty", commit: "70e0efa4", branch: "main" };

// the program
$run(() => {
  let add_class$21$27dom, address$27page, after$27page, again$27intro, alert$21$27page, append$21$27dom, as_queue$27remote, ask$27page, ask_where$27music, ask_where$27where, ask_which$27where, asked$27where, asked_href$27where, at_once$27photos, attribute_of$27dom, audio_close$21$27audio, audio_context$27audio, audio_now$27audio, audio_resume$21$27audio, audio_running$3f$27audio, back$21$27page, bar_key$27bar, bar_player$27bar, bar_wake$21$27bar, biquad$27audio, body$27dom, body_of$27dom, browser_id$27socket, by_id$27dom, cancel_timer$21$27page, capture_pointer$21$27dom, change$27dom, checked$3f$27dom, children_of$27dom, chime_notes$27intro, chimes$27intro, choices$27playlist, choose$27ui, chosen_files$27fetch, clear$21$27dom, clear_source$21$27media, click$27dom, clock$27clock, close$27dom, close_dialog$21$27dom, closest_of$27dom, confirmed$3f$27page, connect$21$27audio, connect$27socket, controls$27remote, converting_refreshes$27search, cookie_get$27page, cookie_set$21$27page, copy_content$21$27dom, data_of$27dom, default_prevented$3f$27dom, delay_node$27audio, destination$27audio, dialogs$3f$27dom, digits$3f$27bar, each_in$27picker, each_of$27intro, each_of$27photos, encode_component$27page, ended$27media, envelope$27intro, every$27page, fetch_text$27fetch, file_input_again$21$27fetch, file_name$27fetch, file_size$27fetch, film_back$27back, film_page$3f$27back, film_plays$27film, filters_apply$27search, first_element_of$27dom, focus$21$27dom, focus_window$21$27page, frame_step$27picker, full$3f$27keypad, fullscreen$21$27page, gain_node$27audio, go$21$27page, go$27bar, handlers$27socket, head_style$27page, heard$27socket, hidden$3f$27dom, hide$21$27remote, history_length$27page, id_of$27dom, import$21$27dom, in_use$3f$27socket, input$27dom, insert_before$21$27dom, intro_plays$27intro, intro_shows$27intro, join_names$27player, kept$3f$27bar, key_of$27dom, keydown$27dom, keypads_work$27keypad, link_address$27page, load$27dom, loadedmetadata$27media, make_element$27dom, make_player$27player, make_player_options$27player, media_by_id$27media, media_duration$27media, media_in$27media, media_loaded$3f$27media, media_paused$3f$27media, media_ready$3f$27media, media_session$21$27media, media_time$27media, mousemove$27dom, music_buttons$27music, muted$3f$27media, new_playlist$27playlist, noise_source$27audio, note$27ui, nothing$27bar, now_ms$27page, nth$27saver, number_of$27film, number_of$27picker, number_of_field$27film, on$27dom, on_document$27dom, on_media_key$27media, on_once$27dom, on_window$27page, only_able$27where, open_socket$27socket, open_window$27page, opener_session_get$27page, origin$27page, oscillator$27audio, other_screens$27where, outline$27subtitles, page_client$27socket, page_title$27page, pagehide$27page, pages_swap$27bar, panner$27audio, param$27audio, part_in$27dom, partials$27intro, path$27page, pause$21$27media, pause$27media, pending$27playlist, photo_dialog$27photos, photos_page$27photos, picker_runs$27picker, picker_work$27picker, pickers_work$27picker, piece$27photos, place_pin$27photos, plain_click$3f$27dom, play$21$27media, play$27media, play_then$21$27media, play_where$27where, player$3f$27player, player_current$27player, player_link$3f$27where, player_media$27player, player_options$3f$27player, player_options_asleep$27player, player_options_bar$27player, player_options_film$27player, player_options_on_load$27player, player_options_on_sleep$27player, player_options_on_wake$27player, player_playing$3f$27player, player_position$27player, player_queue$27player, player_reload$27player, player_send$27player, player_sleep$27player, player_state$27player, player_wake$27player, players_start$27bar, playlists_add$27playlist, plays$27film, pointer_x$27dom, pointer_y$27dom, pointerdown$27dom, pointermove$27dom, pointerup$27dom, pop_out$27playlist, popstate$27page, post_form$21$27fetch, post_piece_watched$21$27fetch, prevent_default$21$27dom, previous_of$27dom, push_address$21$27page, query$27dom, query_all$27dom, query_all_in$27dom, query_has$3f$27page, query_in$27dom, query_with$27page, queue_now$27player, quiet_ms$27photos, ramp_to$21$27audio, random$27page, read_page$27page, ready_to_play$27ready, real_of$27said, rect_of$27dom, referrer$27page, reload$21$27page, reload_when_free$27socket, reloading$27socket, remote_controls$27remote, remove$21$27dom, remove_class$21$27dom, replace_address$21$27page, resize$27page, saver_runs$27saver, saver_shows$27saver, screen_of$27where, screen_plays$27ready, scroll_to_top$21$27page, search_as_typed$27search, search_now$27search, seek$21$27media, seeked$27media, self$27socket, send$27music, send_to$27where, sent$27where, series_views$27series, session_get$27page, session_remove$21$27page, session_set$21$27page, set_at$21$27audio, set_attribute$21$27dom, set_class$21$27dom, set_field$21$27dom, set_hidden$21$27dom, set_muted$21$27media, set_page_style$21$27dom, set_page_title$21$27page, set_poster$21$27media, set_source$21$27media, set_style$21$27dom, set_text$21$27dom, set_title$21$27dom, set_value$21$27audio, set_volume$21$27media, show_modal$21$27dom, show_subtitles$21$27media, shown_ms$27saver, site_path$27bar, socket_address$27browser$2fsocket, socket_open$27browser$2fsocket, socket_send$21$27browser$2fsocket, sound$27intro, stale$21$27socket, start$21$27audio, start_player$27player, stop$21$27audio, submit$27dom, submit_form$21$27dom, subtitle_previews$27subtitles, subtitles_showing$3f$27media, subtitles_shown$27media, swappable$3f$27bar, tab$27socket, tab_id$27socket, tag_of$27dom, targets$27where, text$21$27ready, text$21$27remote, text_of$27dom, this_page$27dom, time_text$27picker, timeupdate$27media, toggle_class$21$27dom, touchstart$27dom, tracks_from$21$27tracks, tries$27photos, user_agent$27page, value_of$27dom, volume$27media, volumechange$27media, wait$27socket, waiting$27where, with_pairs$27player, without$27saver;
  $sym("node");
  $sym("element");
  $sym("event");
  $sym("event-kind");
  (click$27dom = ("click"));
  (input$27dom = ("input"));
  (change$27dom = ("change"));
  (keydown$27dom = ("keydown"));
  (close$27dom = ("close"));
  (mousemove$27dom = ("mousemove"));
  (pointermove$27dom = ("pointermove"));
  (pointerup$27dom = ("pointerup"));
  (pointerdown$27dom = ("pointerdown"));
  (touchstart$27dom = ("touchstart"));
  (submit$27dom = ("submit"));
  (load$27dom = ("load"));
  (query$27dom = function (selector) {
    selector;
    return (document.querySelector($text(selector)) || false);
  });
  (by_id$27dom = function (id) {
    id;
    return (document.getElementById($text(id)) || false);
  });
  (query_all$27dom = function (selector) {
    selector;
    return (Array.from(document.querySelectorAll($text(selector))));
  });
  (query_in$27dom = function (n, selector) {
    n;
    selector;
    return ((n).querySelector($text(selector)) || false);
  });
  (set_title$21$27dom = function (e, text) {
    e;
    text;
    return ((e).title = $text(text));
  });
  (value_of$27dom = function (e) {
    e;
    return $bytes((e).value);
  });
  (focus$21$27dom = function (e) {
    e;
    return ((e).focus());
  });
  (set_field$21$27dom = function (e, value) {
    e;
    value;
    return ((e).value = $text(value));
  });
  (attribute_of$27dom = function (e, name) {
    e;
    name;
    return $bytes((e).getAttribute($text(name)) ?? "");
  });
  (set_attribute$21$27dom = function (e, name, value) {
    e;
    name;
    value;
    return ((e).setAttribute($text(name), $text(value)));
  });
  (clear$21$27dom = function (e) {
    e;
    return ((e).replaceChildren());
  });
  (data_of$27dom = function (e, name) {
    e;
    name;
    return $bytes((e).getAttribute("data-" + $text(name)) ?? "");
  });
  (copy_content$21$27dom = function (to, from) {
    to;
    from;
    return ((to).innerHTML = (from).innerHTML);
  });
  (part_in$27dom = function (n, selector, tag) {
    n;
    selector;
    tag;
    return ((n).querySelector($text(selector)) || document.createElement($text(tag)));
  });
  (query_all_in$27dom = function (n, selector) {
    n;
    selector;
    return (Array.from((n).querySelectorAll($text(selector))));
  });
  (children_of$27dom = function (e) {
    e;
    return (Array.from((e).children));
  });
  (first_element_of$27dom = function (n) {
    n;
    return ((n).firstElementChild || false);
  });
  (tag_of$27dom = function (e) {
    e;
    return $bytes((e).tagName);
  });
  (id_of$27dom = function (e) {
    e;
    return $bytes((e).id);
  });
  (hidden$3f$27dom = function (e) {
    e;
    return ((e).hidden);
  });
  (text_of$27dom = function (e) {
    e;
    return $bytes((e).textContent);
  });
  (previous_of$27dom = function (e) {
    e;
    return ((e).previousElementSibling || false);
  });
  (this_page$27dom = function () {
    return (document);
  });
  (body_of$27dom = function (n) {
    n;
    return ((n).body || false);
  });
  (import$21$27dom = function (e) {
    e;
    return (document.importNode((e), true));
  });
  (insert_before$21$27dom = function (parent, child, before) {
    parent;
    child;
    before;
    return ((parent).insertBefore((child), (before)));
  });
  (body$27dom = function () {
    return (document.body);
  });
  (make_element$27dom = function (tag) {
    tag;
    return (document.createElement($text(tag)));
  });
  (set_text$21$27dom = function (e, text) {
    e;
    text;
    return ((e).textContent = $text(text));
  });
  (set_class$21$27dom = function (e, name) {
    e;
    name;
    return ((e).className = $text(name));
  });
  (append$21$27dom = function (parent, child) {
    parent;
    child;
    return ((parent).appendChild((child)));
  });
  (remove$21$27dom = function (e) {
    e;
    return ((e).remove());
  });
  (show_modal$21$27dom = function (d) {
    d;
    return ((d).showModal());
  });
  (close_dialog$21$27dom = function (d) {
    d;
    return ((d).close());
  });
  (add_class$21$27dom = function (e, name) {
    e;
    name;
    return ((e).classList.add($text(name)));
  });
  (remove_class$21$27dom = function (e, name) {
    e;
    name;
    return ((e).classList.remove($text(name)));
  });
  (toggle_class$21$27dom = function (e, name, on$27dom) {
    e;
    name;
    on$27dom;
    return ((e).classList.toggle($text(name), (on$27dom)));
  });
  (set_style$21$27dom = function (e, name, value) {
    e;
    name;
    value;
    return ((e).style.setProperty($text(name), $text(value)));
  });
  (set_hidden$21$27dom = function (e, hidden) {
    e;
    hidden;
    return ((e).hidden = (hidden));
  });
  (checked$3f$27dom = function (e) {
    e;
    return ((e).checked === true);
  });
  (set_page_style$21$27dom = function (name, value) {
    name;
    value;
    return (document.documentElement.style.setProperty($text(name), $text(value)));
  });
  (submit_form$21$27dom = function (field) {
    field;
    return ((field).form.submit());
  });
  (on$27dom = function (e, kind, handler) {
    e;
    kind;
    handler;
    return ((e).addEventListener((kind), (handler)));
  });
  (on_once$27dom = function (e, kind, handler) {
    e;
    kind;
    handler;
    return ((e).addEventListener((kind), (handler), { once: true }));
  });
  (prevent_default$21$27dom = function (e) {
    e;
    return ((e).preventDefault());
  });
  (on_document$27dom = function (kind, handler) {
    kind;
    handler;
    return (document.addEventListener((kind), (handler)));
  });
  (closest_of$27dom = function (e, selector) {
    e;
    selector;
    return (((e).target && (e).target.closest && (e).target.closest($text(selector))) || false);
  });
  (default_prevented$3f$27dom = function (e) {
    e;
    return ((e).defaultPrevented);
  });
  (dialogs$3f$27dom = function () {
    return (!!window.HTMLDialogElement);
  });
  (key_of$27dom = function (e) {
    e;
    return $bytes((e).key || "");
  });
  (pointer_x$27dom = function (e) {
    e;
    return (((e).clientX || 0));
  });
  (pointer_y$27dom = function (e) {
    e;
    return (((e).clientY || 0));
  });
  (rect_of$27dom = function (e) {
    e;
    return ((() => { const b = (e).getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; })());
  });
  (capture_pointer$21$27dom = function (e, ev) {
    e;
    ev;
    return ((e).setPointerCapture && (ev).pointerId !== undefined && (e).setPointerCapture((ev).pointerId));
  });
  (plain_click$3f$27dom = function (e) {
    e;
    return ((e).button === 0 && !(e).metaKey && !(e).ctrlKey && !(e).shiftKey && !(e).altKey);
  });
  (path$27page = function () {
    return $bytes(location.pathname);
  });
  (origin$27page = function () {
    return $bytes(location.origin);
  });
  (referrer$27page = function () {
    return $bytes(document.referrer);
  });
  (history_length$27page = function () {
    return (history.length);
  });
  (back$21$27page = function () {
    return (history.back());
  });
  (address$27page = function () {
    return $bytes(location.href);
  });
  (link_address$27page = function (a) {
    a;
    return $bytes(((a).target ? "" : new URL((a).getAttribute("href"), location.href).href));
  });
  (query_with$27page = function (name, value) {
    name;
    value;
    return $bytes((() => { const q = new URLSearchParams(location.search); q.set($text(name), $text(value)); return q.toString(); })());
  });
  (push_address$21$27page = function (url) {
    url;
    return (history.pushState({ swapped: true }, "", $text(url)));
  });
  (popstate$27page = ("popstate"));
  (resize$27page = ("resize"));
  (scroll_to_top$21$27page = function () {
    return (window.scrollTo(0, 0));
  });
  (page_title$27page = function (n) {
    n;
    return $bytes((n).title);
  });
  (set_page_title$21$27page = function (title) {
    title;
    return (document.title = $text(title));
  });
  (head_style$27page = function (n) {
    n;
    return ((n).head.querySelector("style") || false);
  });
  (fullscreen$21$27page = function () {
    return ((() => { if (document.documentElement.requestFullscreen) { document.documentElement.requestFullscreen().catch(() => {}); } })());
  });
  (replace_address$21$27page = function (url) {
    url;
    return (history.replaceState(null, "", $text(url)));
  });
  (reload$21$27page = function () {
    return (location.reload());
  });
  (confirmed$3f$27page = function (question) {
    question;
    return (window.confirm($text($text(question))));
  });
  (go$21$27page = function (url) {
    url;
    return (location.href = $text(url));
  });
  (alert$21$27page = function (words) {
    words;
    return (alert($text(words)));
  });
  (ask$27page = function (question, answer) {
    question;
    answer;
    return ((() => { const a = prompt($text(question), $text(answer)); return a === null ? false : $bytes(a); })());
  });
  $sym("window");
  (open_window$27page = function (url, name, features) {
    url;
    name;
    features;
    return (window.open($text(url), $text(name), $text(features)) || false);
  });
  (focus_window$21$27page = function (w) {
    w;
    return ((w).focus());
  });
  (after$27page = function (ms, then) {
    ms;
    then;
    return (setTimeout((then), (ms)));
  });
  (cancel_timer$21$27page = function (id) {
    id;
    return (clearTimeout((id)));
  });
  (every$27page = function (ms, then) {
    ms;
    then;
    return (setInterval((then), (ms)));
  });
  (pagehide$27page = ("pagehide"));
  (on_window$27page = function (kind, handler) {
    kind;
    handler;
    return (window.addEventListener((kind), (handler)));
  });
  (query_has$3f$27page = function (name) {
    name;
    return (new URLSearchParams(location.search).has($text(name)));
  });
  (session_get$27page = function (key) {
    key;
    return $bytes((() => { try { return sessionStorage.getItem($text(key)) || ""; } catch (e) { return ""; } })());
  });
  (session_set$21$27page = function (key, value) {
    key;
    value;
    return ((() => { try { sessionStorage.setItem($text(key), $text(value)); return true; } catch (e) { return false; } })());
  });
  (session_remove$21$27page = function (key) {
    key;
    return ((() => { try { sessionStorage.removeItem($text(key)); } catch (e) {} })());
  });
  (opener_session_get$27page = function (key) {
    key;
    return $bytes((() => { try { return (window.opener && window.opener.sessionStorage.getItem($text(key))) || ""; } catch (e) { return ""; } })());
  });
  (cookie_get$27page = function (name) {
    name;
    return $bytes((() => { const f = document.cookie.split(";").map((c) => c.trim()).find((c) => c.indexOf($text(name) + "=") === 0); return f ? f.slice($text(name).length + 1) : ""; })());
  });
  (cookie_set$21$27page = function (name, value, max_age) {
    name;
    value;
    max_age;
    return (document.cookie = $text(name) + "=" + $text(value) + "; max-age=" + (max_age) + "; path=/; SameSite=Lax");
  });
  (user_agent$27page = function () {
    return $bytes(navigator.userAgent);
  });
  (now_ms$27page = function () {
    return (Date.now());
  });
  (random$27page = function () {
    return (Math.random());
  });
  (encode_component$27page = function (text) {
    text;
    return $bytes(encodeURIComponent($text(text)));
  });
  (read_page$27page = function (html) {
    html;
    return (new DOMParser().parseFromString($text(html), "text/html"));
  });
  $sym("socket");
  (socket_address$27browser$2fsocket = function (path) {
    path;
    return $bytes((location.protocol === "https:" ? "wss://" : "ws://") + location.host + $text(path));
  });
  (socket_open$27browser$2fsocket = function (url, on_open, on_text, on_close) {
    url;
    on_open;
    on_text;
    on_close;
    return ((() => { if (!window.WebSocket) return false; const s = new WebSocket($text(url)); s.addEventListener("open", () => ((on_open))()); s.addEventListener("message", (e) => ((on_text))($bytes(String(e.data)))); s.addEventListener("close", () => ((on_close))()); return s; })());
  });
  (socket_send$21$27browser$2fsocket = function (s, text) {
    s;
    text;
    return ((s).readyState === WebSocket.OPEN ? ((s).send($text(text)), true) : false);
  });
  $sym("media");
  (media_by_id$27media = function (id) {
    id;
    return ((() => { const e = document.getElementById($text(id)); return e instanceof HTMLMediaElement ? e : false; })());
  });
  (media_in$27media = function (n, selector) {
    n;
    selector;
    return ((() => { const e = (n).querySelector($text(selector)); return e instanceof HTMLMediaElement ? e : document.createElement("video"); })());
  });
  (loadedmetadata$27media = ("loadedmetadata"));
  (pause$27media = ("pause"));
  (ended$27media = ("ended"));
  (timeupdate$27media = ("timeupdate"));
  (play$27media = ("play"));
  (volumechange$27media = ("volumechange"));
  (seeked$27media = ("seeked"));
  (media_time$27media = function (m) {
    m;
    return ((m).currentTime || 0);
  });
  (seek$21$27media = function (m, s) {
    m;
    s;
    return ((m).currentTime = (s));
  });
  (media_paused$3f$27media = function (m) {
    m;
    return ((m).paused);
  });
  (media_duration$27media = function (m) {
    m;
    return ((isFinite((m).duration) ? (m).duration : 0));
  });
  (set_source$21$27media = function (m, url) {
    m;
    url;
    return ((m).src = $text(url));
  });
  (play$21$27media = function (m) {
    m;
    return ((m).play().catch(() => {}));
  });
  (pause$21$27media = function (m) {
    m;
    return ((m).pause());
  });
  (clear_source$21$27media = function (m) {
    m;
    return ((m).removeAttribute("src"));
  });
  (play_then$21$27media = function (m, playing, refused) {
    m;
    playing;
    refused;
    return ((m).play().then(() => ((playing))(), () => ((refused))()));
  });
  (media_ready$3f$27media = function (m) {
    m;
    return ((m).readyState >= 2);
  });
  (media_loaded$3f$27media = function (m) {
    m;
    return ((m).readyState >= 1);
  });
  (volume$27media = function (m) {
    m;
    return ((m).volume);
  });
  (set_volume$21$27media = function (m, v) {
    m;
    v;
    return ((m).volume = Math.min(1, Math.max(0, (v))));
  });
  (muted$3f$27media = function (m) {
    m;
    return ((m).muted);
  });
  (set_muted$21$27media = function (m, on$27dom) {
    m;
    on$27dom;
    return ((m).muted = (on$27dom));
  });
  (set_poster$21$27media = function (m, url) {
    m;
    url;
    return ((m).poster = $text(url));
  });
  (subtitles_showing$3f$27media = function (m) {
    m;
    return (Array.prototype.some.call((m).textTracks, (t) => t.mode === "showing"));
  });
  (subtitles_shown$27media = function (m) {
    m;
    return (Array.prototype.findIndex.call((m).textTracks, (t) => t.mode === "showing"));
  });
  (show_subtitles$21$27media = function (m, n) {
    m;
    n;
    return (Array.prototype.forEach.call((m).textTracks, (t, i) => { t.mode = i === (n) ? "showing" : "disabled"; }));
  });
  (media_session$21$27media = function (title, artist, album, art) {
    title;
    artist;
    album;
    art;
    return ((() => { if ("mediaSession" in navigator) { navigator.mediaSession.metadata = new MediaMetadata({ title: $text(title), artist: $text(artist), album: $text(album), artwork: $text(art) ? [{ src: $text(art), sizes: "500x500" }] : [] }); } })());
  });
  (on_media_key$27media = function (action, handler) {
    action;
    handler;
    return ((() => { if ("mediaSession" in navigator) { navigator.mediaSession.setActionHandler($text(action), () => ((handler))()); } })());
  });
  (tab_id$27socket = function () {
    let kept$271, made$272;
    (kept$271 = session_get$27page("reel-tab"));
    if ((($B["equal?"](kept$271, "") === false) ? ($B["equal?"](kept$271, opener_session_get$27page("reel-tab")) === false) : false)) {
      return kept$271;
    } else {
      (made$272 = $B["random-hex"](8));
      session_set$21$27page("reel-tab", made$272);
      return made$272;
    }
  });
  (tab$27socket = tab_id$27socket());
  (browser_id$27socket = function () {
    let kept$273, made$274;
    (kept$273 = cookie_get$27page("reel-browser"));
    if ($B["equal?"](kept$273, "")) {
      (made$274 = $B["random-hex"](16));
      cookie_set$21$27page("reel-browser", made$274, 315360000);
      return made$274;
    } else {
      return kept$273;
    }
  });
  (self$27socket = $B["map-of"]());
  (handlers$27socket = $B["map-of"]());
  (open_socket$27socket = false);
  (wait$27socket = 1000);
  (heard$27socket = function (text) {
    let each$276, msg$275;
    (msg$275 = $B["json-read"](text, false));
    if ($B["map?"](msg$275)) {
      ($B["equal?"]($B["map-ref"](msg$275, "type", ""), "you") ? (set_page_style$21$27dom("--safe-w", $B["string-append"]($B["number->string"]($B["map-ref"](msg$275, "safe_w", 80)), "vw")), set_page_style$21$27dom("--safe-h", $B["string-append"]($B["number->string"]($B["map-ref"](msg$275, "safe_h", 90)), "vh")), (self$27socket = $theMap(msg$275)), ((($B["equal?"]($B["map-ref"](msg$275, "client", ""), "") === false) ? ($B["equal?"]($B["map-ref"](msg$275, "client", ""), page_client$27socket()) === false) : false) ? (stale$21$27socket, (reloading$27socket ? false : ((reloading$27socket = true), reload_when_free$27socket()))) : false)) : false);
      (each$276 = function (l) {
        for (;;) {
          if ($B["null?"](l)) {
            return true;
          } else {
            $B["car"](l)(text, msg$275);
            const $t0 = $B["cdr"](l);
            l = $t0;
            continue;
          }
        }
      });
      return each$276($B["map-ref"](handlers$27socket, $B["map-ref"](msg$275, "type", ""), null));
    } else {
      return false;
    }
  });
  (page_client$27socket = function () {
    let s$277;
    (s$277 = query$27dom("script[data-client]"));
    if ((s$277) !== false) {
      return data_of$27dom(s$277, "client");
    } else {
      return "";
    }
  });
  (in_use$3f$27socket = function () {
    let all$278, loop$279;
    (all$278 = query_all$27dom("video, audio"));
    (loop$279 = function (i) {
      let m$2710, or$27value$2711;
      for (;;) {
        if ((i === $B["vector-length"](all$278))) {
          return false;
        } else {
          (m$2710 = $B["vector-ref"](all$278, i));
          if (((or$27value$2711 = (media_paused$3f$27media(m$2710) === false)), (or$27value$2711 ? or$27value$2711 : ((media_time$27media(m$2710) > 0.0) ? (media_time$27media(m$2710) < (media_duration$27media(m$2710) - 1.0)) : false)))) {
            return true;
          } else {
            const $t0 = (i + 1);
            i = $t0;
            continue;
          }
        }
      }
    });
    return loop$279(0);
  });
  (reloading$27socket = false);
  (stale$21$27socket = function () {
    if (reloading$27socket) {
      return false;
    } else {
      (reloading$27socket = true);
      return reload_when_free$27socket();
    }
  });
  (reload_when_free$27socket = function () {
    if ((in_use$3f$27socket()) !== false) {
      return after$27page(10000, reload_when_free$27socket);
    } else {
      return reload$21$27page();
    }
  });
  (connect$27socket = function () {
    return (open_socket$27socket = socket_open$27browser$2fsocket(socket_address$27browser$2fsocket("/socket"), function () {
      let msg$27i1;
      (wait$27socket = 1000);
      (msg$27i1 = $B["map-of"]("type", "hello", "id", browser_id$27socket(), "tab", tab$27socket, "screen", ((by_id$27dom("ready")) !== false ? true : false), "agent", user_agent$27page()));
      if ((open_socket$27socket) !== false) {
        return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i1));
      } else {
        return false;
      }
    }, heard$27socket, function () {
      (open_socket$27socket = false);
      after$27page(wait$27socket, connect$27socket);
      return (wait$27socket = (((wait$27socket * 2) > 30000) ? 30000 : (wait$27socket * 2)));
    }));
  });
  (film_page$3f$27back = function (p) {
    let digits$3f, rest$2713;
    (digits$3f = function (s, i) {
      let b$2712;
      for (;;) {
        if ((i === $B["string-length"](s))) {
          return (i > 0);
        } else {
          (b$2712 = $B["byte-ref"](s, i));
          if ((b$2712 >= 48)) {
            if ((b$2712 <= 57)) {
              const $t0 = s;
              const $t1 = (i + 1);
              s = $t0;
              i = $t1;
              continue;
            } else {
              return false;
            }
          } else {
            return false;
          }
        }
      }
    });
    if ($B["string-prefix?"]("/film/", p)) {
      (rest$2713 = $B["substring"](p, 6, $B["string-length"](p)));
      return digits$3f(($B["string-suffix?"]("/", rest$2713) ? $B["substring"](rest$2713, 0, ($B["string-length"](rest$2713) - 1)) : rest$2713), 0);
    } else {
      return false;
    }
  });
  (film_back$27back = function () {
    let brand$2714;
    (brand$2714 = query$27dom("[data-brand]"));
    if (((brand$2714) !== false ? ((film_page$3f$27back(path$27page())) !== false ? ($B["string-prefix?"]($B["string-append"](origin$27page(), "/"), referrer$27page()) ? (history_length$27page() >= 2) : false) : false) : false)) {
      set_title$21$27dom(brand$2714, "Back");
      return on$27dom(brand$2714, click$27dom, function (e) {
        if (plain_click$3f$27dom(e)) {
          prevent_default$21$27dom(e);
          return back$21$27page();
        } else {
          return false;
        }
      });
    } else {
      return false;
    }
  });
  $sym("file");
  (fetch_text$27fetch = function (url, then) {
    url;
    then;
    return (fetch($text(url)).then((r) => r.text().then((t) => ((then))(r.status, $bytes(t))), () => ((then))(0, "")));
  });
  (chosen_files$27fetch = function (e) {
    e;
    return (Array.from((e).files || []));
  });
  (file_name$27fetch = function (f) {
    f;
    return $bytes($bytes((f).name));
  });
  (file_input_again$21$27fetch = function (e) {
    e;
    return ((() => { const n = (e).cloneNode(false); n.value = ""; (e).removeAttribute("id"); (e).hidden = true; (e).after(n); return n; })());
  });
  (file_size$27fetch = function (f) {
    f;
    return ((f).size);
  });
  (post_piece_watched$21$27fetch = function (url, f, start, end, quiet, progress, then) {
    url;
    f;
    start;
    end;
    quiet;
    progress;
    then;
    return ((() => { const x = new XMLHttpRequest(); let done = false, timer = 0;
      const finish = (s, t) => { if (!done) { done = true; clearTimeout(timer); ((then))(s, t); } };
      const watch = () => { clearTimeout(timer); timer = setTimeout(() => { finish(0, "timed out, readyState " + x.readyState); x.abort(); }, (quiet)); };
      x.open("POST", $text(url));
      x.setRequestHeader("Content-Type", "application/octet-stream");
      x.upload.onprogress = (e) => { watch(); ((progress))(e.loaded); };
      x.onload = () => finish(x.status, $bytes(x.responseText));
      x.onerror = () => finish(0, "network error, readyState " + x.readyState);
      x.onabort = () => finish(0, "aborted");
      (f).slice((start), (end)).arrayBuffer().then((b) => { watch(); x.send(b); },
      (e) => finish(-1, $bytes((e && e.name) || "unreadable"))); })());
  });
  (post_form$21$27fetch = function (url, fields) {
    url;
    fields;
    return (fetch($text(url), { method: "POST", body: $text(fields), keepalive: true, headers: { "Content-Type": "application/x-www-form-urlencoded" } }).catch(() => {}));
  });
  (search_now$27search = function (box) {
    let url$2715;
    (url$2715 = $B["string-append"]("/search?q=", encode_component$27page(value_of$27dom(box))));
    return fetch_text$27fetch(url$2715, function (status, html) {
      let main$2717, page$2716, sheet$2721, style$2719, their_sheet$2722, their_style$2720, theirs$2718;
      (page$2716 = read_page$27page(html));
      (main$2717 = query$27dom("main"));
      (theirs$2718 = query_in$27dom(page$2716, "main"));
      (style$2719 = query$27dom("style"));
      (their_style$2720 = query_in$27dom(page$2716, "style"));
      (sheet$2721 = query$27dom("link[data-sheet]"));
      (their_sheet$2722 = query_in$27dom(page$2716, "link[data-sheet]"));
      if ((((main$2717) !== false ? ((theirs$2718) !== false ? (status === 200) : false) : false)) !== false) {
        ((((style$2719) !== false ? their_style$2720 : false)) !== false ? copy_content$21$27dom(style$2719, their_style$2720) : false);
        (((sheet$2721) !== false ? ((their_sheet$2722) !== false ? ($B["equal?"](attribute_of$27dom(sheet$2721, "href"), attribute_of$27dom(their_sheet$2722, "href")) === false) : false) : false) ? set_attribute$21$27dom(sheet$2721, "href", attribute_of$27dom(their_sheet$2722, "href")) : false);
        copy_content$21$27dom(main$2717, theirs$2718);
        set_attribute$21$27dom(main$2717, "class", attribute_of$27dom(theirs$2718, "class"));
        replace_address$21$27page(url$2715);
        return focus$21$27dom(box);
      } else {
        return false;
      }
    });
  });
  (search_as_typed$27search = function () {
    let box$2723, typing$2724;
    (box$2723 = query$27dom("input[data-search]"));
    (typing$2724 = 0);
    if ((box$2723) !== false) {
      return on$27dom(box$2723, input$27dom, function (e) {
        cancel_timer$21$27page(typing$2724);
        return (typing$2724 = after$27page(250, function () {
          return search_now$27search(box$2723);
        }));
      });
    } else {
      return false;
    }
  });
  (filters_apply$27search = function () {
    let each$2726, filters$2725;
    (filters$2725 = query_all$27dom("[data-filter]"));
    (each$2726 = function (i) {
      let f$2727;
      if ((i < $B["vector-length"](filters$2725))) {
        (f$2727 = $B["vector-ref"](filters$2725, i));
        on$27dom(f$2727, change$27dom, function (e) {
          return submit_form$21$27dom(f$2727);
        });
        return each$2726((i + 1));
      } else {
        return false;
      }
    });
    return each$2726(0);
  });
  (converting_refreshes$27search = function () {
    let n$2729, refresh$2728;
    (refresh$2728 = query$27dom("[data-refresh]"));
    if ((refresh$2728) !== false) {
      return after$27page((1000 * ((n$2729 = $B["string->number"](data_of$27dom(refresh$2728, "refresh"))), ((n$2729) !== false ? $B["exact"](n$2729) : 30))), function () {
        return reload$21$27page();
      });
    } else {
      return false;
    }
  });
  $sym("audio-context");
  $sym("audio-node");
  $sym("audio-param");
  (audio_context$27audio = function () {
    return ((() => { const C = window.AudioContext || window.webkitAudioContext; return C ? new C() : false; })());
  });
  (audio_running$3f$27audio = function (c) {
    c;
    return ((c).state === "running");
  });
  (audio_resume$21$27audio = function (c, then) {
    c;
    then;
    return ((c).resume().then(() => ((then))(), () => ((then))()));
  });
  (audio_close$21$27audio = function (c) {
    c;
    return ((c).close().catch(() => {}));
  });
  (audio_now$27audio = function (c) {
    c;
    return ((c).currentTime);
  });
  (destination$27audio = function (c) {
    c;
    return ((c).destination);
  });
  (gain_node$27audio = function (c) {
    c;
    return ((c).createGain());
  });
  (oscillator$27audio = function (c, kind) {
    c;
    kind;
    return ((() => { const o = (c).createOscillator(); o.type = $text(kind); return o; })());
  });
  (biquad$27audio = function (c, kind) {
    c;
    kind;
    return ((() => { const f = (c).createBiquadFilter(); f.type = $text(kind); return f; })());
  });
  (delay_node$27audio = function (c, most) {
    c;
    most;
    return ((c).createDelay((most)));
  });
  (panner$27audio = function (c) {
    c;
    return ((c).createStereoPanner ? (c).createStereoPanner() : false);
  });
  (noise_source$27audio = function (c, seconds) {
    c;
    seconds;
    return ((() => { const b = (c).createBuffer(1, Math.floor((c).sampleRate * (seconds)), (c).sampleRate); const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; const s = (c).createBufferSource(); s.buffer = b; return s; })());
  });
  (connect$21$27audio = function (from, to) {
    from;
    to;
    return ((from).connect((to)));
  });
  (param$27audio = function (n, name) {
    n;
    name;
    return ((n)[$text(name)]);
  });
  (set_value$21$27audio = function (p, value) {
    p;
    value;
    return ((p).value = (value));
  });
  (set_at$21$27audio = function (p, value, at) {
    p;
    value;
    at;
    return ((p).setValueAtTime((value), (at)));
  });
  (ramp_to$21$27audio = function (p, value, at) {
    p;
    value;
    at;
    return ((p).exponentialRampToValueAtTime((value), (at)));
  });
  (start$21$27audio = function (n, at) {
    n;
    at;
    return ((n).start((at)));
  });
  (stop$21$27audio = function (n, at) {
    n;
    at;
    return ((n).stop((at)));
  });
  (again$27intro = function () {
    return false;
  });
  (intro_plays$27intro = function () {
    let intro$2730;
    (intro$2730 = by_id$27dom("intro"));
    if ((intro$2730) !== false) {
      return intro_shows$27intro(intro$2730);
    } else {
      return false;
    }
  });
  (intro_shows$27intro = function (intro) {
    let audio$2731, begin_playing$2736, gone$2733, leave$2734, or$27value$2741, or$27value$2742, or$27value$2743, show$2737, start$2735, started$2732;
    (audio$2731 = false);
    (started$2732 = false);
    (gone$2733 = false);
    (leave$2734 = function () {
      let done$2738;
      if (gone$2733) {
        return false;
      } else {
        (gone$2733 = true);
        add_class$21$27dom(intro, "leaving");
        after$27page(600, function () {
          return set_hidden$21$27dom(intro, true);
        });
        (done$2738 = audio$2731);
        if ((done$2738) !== false) {
          return after$27page(4000, function () {
            return audio_close$21$27audio(done$2738);
          });
        } else {
          return false;
        }
      }
    });
    (start$2735 = function () {
      if (started$2732) {
        return false;
      } else {
        (started$2732 = true);
        add_class$21$27dom(intro, "playing");
        (((audio$2731) !== false ? audio_running$3f$27audio(audio$2731) : false) ? sound$27intro(audio$2731) : false);
        return after$27page(3700, leave$2734);
      }
    });
    (begin_playing$2736 = function () {
      if (((audio$2731) !== false ? (audio_running$3f$27audio(audio$2731) === false) : false)) {
        return audio_resume$21$27audio(audio$2731, start$2735);
      } else {
        return start$2735();
      }
    });
    (show$2737 = function (asked) {
      let or$27value$2739, or$27value$2740;
      (audio$2731 = audio_context$27audio());
      (started$2732 = false);
      (gone$2733 = false);
      remove_class$21$27dom(intro, "leaving");
      remove_class$21$27dom(intro, "playing");
      set_hidden$21$27dom(intro, false);
      if ((((or$27value$2739 = asked), (or$27value$2739 ? or$27value$2739 : ((or$27value$2740 = (audio$2731 === false)), (or$27value$2740 ? or$27value$2740 : ((audio$2731) !== false ? audio_running$3f$27audio(audio$2731) : false)))))) !== false) {
        return begin_playing$2736();
      } else {
        return false;
      }
    });
    on$27dom(intro, click$27dom, function (e) {
      if (started$2732) {
        return leave$2734();
      } else {
        return begin_playing$2736();
      }
    });
    on_document$27dom(keydown$27dom, function (e) {
      if (gone$2733) {
        return false;
      } else {
        if ($B["equal?"](key_of$27dom(e), "Escape")) {
          return leave$2734();
        } else {
          if ((started$2732 === false)) {
            return begin_playing$2736();
          } else {
            return false;
          }
        }
      }
    });
    (again$27intro = function () {
      return show$2737(true);
    });
    if ((((or$27value$2741 = by_id$27dom("player")), ((or$27value$2741) !== false ? or$27value$2741 : ((or$27value$2742 = by_id$27dom("ready")), ((or$27value$2742) !== false ? or$27value$2742 : ((or$27value$2743 = query$27dom("[data-profiles]")), ((or$27value$2743) !== false ? or$27value$2743 : query$27dom("[data-help]")))))))) !== false) {
      return false;
    } else {
      if ((($B["equal?"](session_get$27page("hazelflix-intro"), "") === false) ? (query_has$3f$27page("intro") === false) : false)) {
        return false;
      } else {
        if ((session_set$21$27page("hazelflix-intro", "1") === false)) {
          return false;
        } else {
          return show$2737(false);
        }
      }
    }
  });
  (envelope$27intro = function (g, at, attack, peak, hold, release) {
    let p$2744;
    (p$2744 = param$27audio(g, "gain"));
    set_at$21$27audio(p$2744, 0.0001, 0.0);
    set_at$21$27audio(p$2744, 0.0001, at);
    ramp_to$21$27audio(p$2744, peak, (at + attack));
    set_at$21$27audio(p$2744, peak, (at + (attack + hold)));
    return ramp_to$21$27audio(p$2744, 0.0001, (at + (attack + (hold + release))));
  });
  (each_of$27intro = function (l, f) {
    for (;;) {
      if ($B["null?"](l)) {
        return true;
      } else {
        f($B["car"](l));
        const $t0 = $B["cdr"](l);
        const $t1 = f;
        l = $t0;
        f = $t1;
        continue;
      }
    }
  });
  (sound$27intro = function (c) {
    let at$2755, band$2753, echo$2747, feedback$2748, hg$2754, hiss$2752, note$2757, notes$2758, open$2756, out$2746, t0$2745, wet$2749;
    (t0$2745 = (audio_now$27audio(c) + 0.050000000000000003));
    (out$2746 = gain_node$27audio(c));
    (echo$2747 = delay_node$27audio(c, 1.0));
    (feedback$2748 = gain_node$27audio(c));
    (wet$2749 = gain_node$27audio(c));
    set_value$21$27audio(param$27audio(out$2746, "gain"), 0.69999999999999996);
    connect$21$27audio(out$2746, destination$27audio(c));
    set_value$21$27audio(param$27audio(echo$2747, "delayTime"), 0.27000000000000002);
    set_value$21$27audio(param$27audio(feedback$2748, "gain"), 0.32000000000000001);
    set_value$21$27audio(param$27audio(wet$2749, "gain"), 0.28000000000000003);
    connect$21$27audio(echo$2747, feedback$2748);
    connect$21$27audio(feedback$2748, echo$2747);
    connect$21$27audio(echo$2747, wet$2749);
    connect$21$27audio(wet$2749, destination$27audio(c));
    connect$21$27audio(out$2746, echo$2747);
    each_of$27intro(new Pair(49.0, new Pair(49.600000000000001, null)), function (f) {
      let g$2751, o$2750;
      (o$2750 = oscillator$27audio(c, "sine"));
      (g$2751 = gain_node$27audio(c));
      set_at$21$27audio(param$27audio(o$2750, "frequency"), f, t0$2745);
      ramp_to$21$27audio(param$27audio(o$2750, "frequency"), (f * 1.1200000000000001), (t0$2745 + 2.2999999999999998));
      envelope$27intro(g$2751, t0$2745, 1.6000000000000001, 0.32000000000000001, 0.59999999999999998, 1.6000000000000001);
      connect$21$27audio(o$2750, g$2751);
      connect$21$27audio(g$2751, out$2746);
      start$21$27audio(o$2750, t0$2745);
      return stop$21$27audio(o$2750, (t0$2745 + 4.2000000000000002));
    });
    ((hiss$2752 = noise_source$27audio(c, 2.0)), (band$2753 = biquad$27audio(c, "bandpass")), (hg$2754 = gain_node$27audio(c)), set_value$21$27audio(param$27audio(band$2753, "Q"), 6.0), set_at$21$27audio(param$27audio(band$2753, "frequency"), 700.0, (t0$2745 + 1.1000000000000001)), ramp_to$21$27audio(param$27audio(band$2753, "frequency"), 7000.0, (t0$2745 + 2.2999999999999998)), envelope$27intro(hg$2754, (t0$2745 + 1.1000000000000001), 0.69999999999999996, 0.089999999999999997, 0.29999999999999999, 0.5), connect$21$27audio(hiss$2752, band$2753), connect$21$27audio(band$2753, hg$2754), connect$21$27audio(hg$2754, out$2746), start$21$27audio(hiss$2752, (t0$2745 + 1.1000000000000001)), stop$21$27audio(hiss$2752, (t0$2745 + 3.1000000000000001)));
    (at$2755 = (t0$2745 + 2.2999999999999998));
    (open$2756 = biquad$27audio(c, "lowpass"));
    set_at$21$27audio(param$27audio(open$2756, "frequency"), 500.0, at$2755);
    ramp_to$21$27audio(param$27audio(open$2756, "frequency"), 3000.0, (at$2755 + 1.2));
    connect$21$27audio(open$2756, out$2746);
    (note$2757 = function (f, i) {
      return each_of$27intro(new Pair(-6.0, new Pair(6.0, null)), function (cents) {
        let g$2760, o$2759;
        (o$2759 = oscillator$27audio(c, "triangle"));
        (g$2760 = gain_node$27audio(c));
        set_value$21$27audio(param$27audio(o$2759, "frequency"), f);
        set_value$21$27audio(param$27audio(o$2759, "detune"), cents);
        envelope$27intro(g$2760, (at$2755 + (i * 0.02)), 0.40000000000000002, 0.040000000000000001, 0.59999999999999998, 2.3999999999999999);
        connect$21$27audio(o$2759, g$2760);
        connect$21$27audio(g$2760, open$2756);
        start$21$27audio(o$2759, at$2755);
        return stop$21$27audio(o$2759, (at$2755 + 3.6000000000000001));
      });
    });
    (notes$2758 = function (l, i) {
      for (;;) {
        if ($B["null?"](l)) {
          return true;
        } else {
          note$2757($B["car"](l), i);
          const $t0 = $B["cdr"](l);
          const $t1 = (i + 1.0);
          l = $t0;
          i = $t1;
          continue;
        }
      }
    });
    notes$2758(new Pair(110.0, new Pair(164.81, new Pair(220.0, new Pair(277.18000000000001, new Pair(329.63, null))))), 0.0);
    return chimes$27intro(c, out$2746, at$2755);
  });
  (chime_notes$27intro = $B["vector"](880.0, 987.76999999999998, 1108.73, 1318.51, 1479.98, 1760.0, 1975.53, 2217.46));
  (partials$27intro = new Pair(new Pair(1.0, new Pair(1.0, new Pair(3.2000000000000002, null))), new Pair(new Pair(2.7599999999999998, new Pair(0.41999999999999998, new Pair(1.8999999999999999, null))), new Pair(new Pair(5.4000000000000004, new Pair(0.20000000000000001, new Pair(1.1000000000000001, null))), new Pair(new Pair(8.9299999999999997, new Pair(0.089999999999999997, new Pair(0.59999999999999998, null))), null)))));
  (chimes$27intro = function (c, out, at) {
    let strike;
    (strike = function (i, when, gap, last) {
      let first$2761, n$2762, place$2764, strength$2763;
      if ((i < 11)) {
        (first$2761 = $B["exact"]($B["floor"]((random$27page() * 8))));
        (n$2762 = ((first$2761 === last) ? $B["modulo"]((first$2761 + (1 + $B["exact"]($B["floor"]((random$27page() * 3))))), 8) : first$2761));
        (strength$2763 = (0.074999999999999997 * ((1.0 - ($B["inexact"](i) / 14.0)) * (0.69999999999999996 + (random$27page() * 0.5)))));
        (place$2764 = panner$27audio(c));
        ((place$2764) !== false ? (set_value$21$27audio(param$27audio(place$2764, "pan"), ((random$27page() * 1.3999999999999999) - 0.69999999999999996)), connect$21$27audio(place$2764, out)) : false);
        each_of$27intro(partials$27intro, function (p) {
          return each_of$27intro(new Pair(-4.0, new Pair(4.0, null)), function (cents) {
            let g$2766, o$2765, ring$2767;
            (o$2765 = oscillator$27audio(c, "sine"));
            (g$2766 = gain_node$27audio(c));
            (ring$2767 = $B["car"]($B["cdr"]($B["cdr"](p))));
            set_value$21$27audio(param$27audio(o$2765, "frequency"), ($B["vector-ref"](chime_notes$27intro, n$2762) * $B["car"](p)));
            set_value$21$27audio(param$27audio(o$2765, "detune"), (cents + ((random$27page() * 4.0) - 2.0)));
            set_at$21$27audio(param$27audio(g$2766, "gain"), 0.0001, when);
            ramp_to$21$27audio(param$27audio(g$2766, "gain"), (strength$2763 * $B["car"]($B["cdr"](p))), (when + 0.0040000000000000001));
            ramp_to$21$27audio(param$27audio(g$2766, "gain"), 0.0001, (when + ring$2767));
            connect$21$27audio(o$2765, g$2766);
            connect$21$27audio(g$2766, ((place$2764) !== false ? place$2764 : out));
            start$21$27audio(o$2765, when);
            return stop$21$27audio(o$2765, (when + (ring$2767 + 0.050000000000000003)));
          });
        });
        return strike((i + 1), (when + (gap + (random$27page() * gap))), (gap * 1.22), n$2762);
      } else {
        return true;
      }
    });
    return strike(0, (at + 0.02), 0.070000000000000007, -1);
  });
  (clock$27clock = function (s) {
    let h$2769, m$2770, n$27i2, n$27i3, t$2768;
    (t$2768 = ((s > 0.0) ? $B["exact"]($B["floor"](s)) : 0));
    (h$2769 = $B["quotient"](t$2768, 3600));
    (m$2770 = $B["quotient"]($B["remainder"](t$2768, 3600), 60));
    return $B["string-append"](((h$2769 > 0) ? $B["string-append"]($B["number->string"](h$2769), ":", ((n$27i2 = m$2770), ((n$27i2 < 10) ? $B["string-append"]("0", $B["number->string"](n$27i2)) : $B["number->string"](n$27i2)))) : $B["number->string"](m$2770)), ":", ((n$27i3 = $B["remainder"](t$2768, 60)), ((n$27i3 < 10) ? $B["string-append"]("0", $B["number->string"](n$27i3)) : $B["number->string"](n$27i3))));
  });
  (real_of$27said = function (x) {
    if ($B["number?"](x)) {
      return $theReal((x + 0.0));
    } else {
      return 0.0;
    }
  });
  (tracks_from$21$27tracks = function (video, seconds) {
    let copied$21$2775, each$2777, from$2773, shown$2774, tracks$2772;
    (tracks$2772 = query_all_in$27dom(video, "track"));
    const $c0 = $B["floor"](seconds);
    if (!Number.isInteger($c0)) throw $notInteger;
    (from$2773 = $c0);
    (shown$2774 = subtitles_shown$27media(video));
    (copied$21$2775 = function (old, t, name) {
      let v$2776;
      (v$2776 = attribute_of$27dom(old, name));
      if ($B["equal?"](v$2776, "")) {
        return false;
      } else {
        return set_attribute$21$27dom(t, name, v$2776);
      }
    });
    (each$2777 = function (n, changed) {
      let old$2778, or$27value$2781, q$2771$27i5, src$2779, src$27i4, t$2782, wanted$2780;
      for (;;) {
        if ((n < $B["vector-length"](tracks$2772))) {
          (old$2778 = $B["vector-ref"](tracks$2772, n));
          (src$2779 = ((src$27i4 = attribute_of$27dom(old$2778, "src")), ((q$2771$27i5 = $B["string-contains"](src$27i4, "?")), ((q$2771$27i5 < 0) ? src$27i4 : $B["substring"](src$27i4, 0, q$2771$27i5)))));
          (wanted$2780 = ((from$2773 > 0) ? $B["string-append"](src$2779, "?t=", $B["number->string"](from$2773)) : src$2779));
          if (((or$27value$2781 = $B["equal?"](src$2779, "")), (or$27value$2781 ? or$27value$2781 : $B["equal?"](wanted$2780, attribute_of$27dom(old$2778, "src"))))) {
            const $t0 = (n + 1);
            const $t1 = changed;
            n = $t0;
            changed = $t1;
            continue;
          } else {
            (t$2782 = make_element$27dom("track"));
            copied$21$2775(old$2778, t$2782, "kind");
            copied$21$2775(old$2778, t$2782, "srclang");
            copied$21$2775(old$2778, t$2782, "label");
            (media_loaded$3f$27media(video) ? false : copied$21$2775(old$2778, t$2782, "default"));
            set_attribute$21$27dom(t$2782, "src", wanted$2780);
            insert_before$21$27dom(video, t$2782, old$2778);
            remove$21$27dom(old$2778);
            const $t0 = (n + 1);
            const $t1 = true;
            n = $t0;
            changed = $t1;
            continue;
          }
        } else {
          if ((changed ? media_loaded$3f$27media(video) : false)) {
            return show_subtitles$21$27media(video, shown$2774);
          } else {
            return false;
          }
        }
      }
    });
    return each$2777(0, false);
  });
  ($B["%record-register"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|"), (make_player_options$27player = function (asleep, bar, film, on_load, on_wake, on_sleep) {
    return $B["%record-make"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", asleep, bar, film, on_load, on_wake, on_sleep);
  }), (player_options_asleep$27player = function (r) {
    return $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 0, r);
  }), (player_options_bar$27player = function (r) {
    return $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 1, r);
  }), (player_options_film$27player = function (r) {
    return $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 2, r);
  }), (player_options_on_load$27player = function (r) {
    return $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 3, r);
  }), (player_options_on_wake$27player = function (r) {
    return $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 4, r);
  }), (player_options_on_sleep$27player = function (r) {
    return $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 5, r);
  }), (player_options$3f$27player = function (v) {
    return $B["%record-is"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", v);
  }));
  ($B["%record-register"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|"), (make_player$27player = function (wake, sleep, send, position, current, playing$3f, queue, state, reload, media) {
    return $B["%record-make"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", wake, sleep, send, position, current, playing$3f, queue, state, reload, media);
  }), (player_wake$27player = function (r) {
    return $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 0, r);
  }), (player_sleep$27player = function (r) {
    return $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 1, r);
  }), (player_send$27player = function (r) {
    return $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 2, r);
  }), (player_position$27player = function (r) {
    return $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 3, r);
  }), (player_current$27player = function (r) {
    return $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 4, r);
  }), (player_playing$3f$27player = function (r) {
    return $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 5, r);
  }), (player_queue$27player = function (r) {
    return $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 6, r);
  }), (player_state$27player = function (r) {
    return $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 7, r);
  }), (player_reload$27player = function (r) {
    return $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 8, r);
  }), (player_media$27player = function (r) {
    return $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 9, r);
  }), (player$3f$27player = function (v) {
    return $B["%record-is"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", v);
  }));
  (queue_now$27player = 0);
  (with_pairs$27player = function (m, l) {
    for (;;) {
      if ($B["null?"](l)) {
        return m;
      } else {
        const $t0 = $B["map-set"](m, $B["car"]($B["car"](l)), $B["cdr"]($B["car"](l)));
        const $t1 = $B["cdr"](l);
        m = $t0;
        l = $t1;
        continue;
      }
    }
  });
  (join_names$27player = function (l) {
    if ($B["null?"](l)) {
      return "";
    } else {
      if ($B["null?"]($B["cdr"](l))) {
        return $B["car"](l);
      } else {
        return $B["string-append"]($B["car"](l), ", ", join_names$27player($B["cdr"](l)));
      }
    }
  });
  (start_player$27player = function (root, options) {
    let art$2786, asleep$2798, bar$2799, current$27104, current$27i82, dragging$2795, expected$27105, film_of$27100, handler$27i64, handler$27i65, handler$27i67, handler$27i70, heard$2794, items$27102, labels$21$27107, list_items$27112, listed$2796, live$2797, load$27dom$27108, loaded$2792, media$2785, media$27i87, number_in$27116, offset$2793, play_or_not$27109, playing$3f$27i83, position$27106, position$27i81, queue$27i84, queues$21$27113, received$2791, reload$27i86, render$27110, row$21$27111, seek$2787, select$27163, send$27103, send$27i80, sleep$27115, sleep$27i79, start$2788, state$2790, state$27i85, told$27101, volume$27media$27179, wake$27114, wake$27i78, wanted$2789, x$27i6;
    (media$2785 = media_in$27media(root, "[data-p=media]"));
    (art$2786 = part_in$27dom(root, $B["string-append"]("[data-p=", "art", "]"), "img"));
    (seek$2787 = part_in$27dom(root, $B["string-append"]("[data-p=", "seek", "]"), "input"));
    (start$2788 = part_in$27dom(root, $B["string-append"]("[data-p=", "start", "]"), "button"));
    (wanted$2789 = ((x$27i6 = $B["string->number"](data_of$27dom(root, "queue"))), $B["exact"]($B["floor"](real_of$27said(x$27i6)))));
    (state$2790 = false);
    (received$2791 = 0.0);
    (loaded$2792 = 0);
    (offset$2793 = 0.0);
    (heard$2794 = false);
    (dragging$2795 = false);
    (listed$2796 = "");
    (live$2797 = false);
    (asleep$2798 = $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 0, options));
    (bar$2799 = $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 1, options));
    (asleep$2798 ? false : (queue_now$27player = wanted$2789));
    (film_of$27100 = function (item) {
      let kind$2783$27i7, or$27value$2784$27i8;
      if (((kind$2783$27i7 = $B["map-ref"](item, "kind", "")), ((or$27value$2784$27i8 = $B["equal?"](kind$2783$27i7, "film")), (or$27value$2784$27i8 ? or$27value$2784$27i8 : $B["equal?"](kind$2783$27i7, "episode"))))) {
        return $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 2, options)(item);
      } else {
        return false;
      }
    });
    (told$27101 = function () {
      if ((state$2790) !== false) {
        return state$2790;
      } else {
        return $B["map-of"]();
      }
    });
    (items$27102 = function () {
      return $B["map-ref"](told$27101(), "items", $B["vector"]());
    });
    (send$27103 = function (op, extra) {
      let msg$27i9;
      (msg$27i9 = with_pairs$27player($B["map-of"]("type", "queue", "op", op, "queue", ((state$2790) !== false ? $B["map-ref"](told$27101(), "id", 0) : wanted$2789)), extra));
      if ((open_socket$27socket) !== false) {
        return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i9));
      } else {
        return false;
      }
    });
    (current$27104 = function () {
      if (($B["vector-length"](items$27102()) > 0)) {
        return $B["vector-ref"](items$27102(), $B["map-ref"](told$27101(), "at", 0));
      } else {
        return false;
      }
    });
    (expected$27105 = function () {
      let x$27i10;
      return (real_of$27said($B["map-ref"](told$27101(), "position", 0)) + (((x$27i10 = $B["map-ref"](told$27101(), "paused", false)), ((x$27i10) !== false ? (((x$27i10 === $sym("null")) === false) ? (($B["equal?"](x$27i10, 0) === false) ? ($B["equal?"](x$27i10, "") === false) : false) : false) : false)) ? 0.0 : ((now_ms$27page() - received$2791) / 1000.0)));
    });
    (position$27106 = function () {
      return (offset$2793 + media_time$27media(media$2785));
    });
    (labels$21$27107 = function (item, artist_text, artist_href, album_text, album_href) {
      let album$27118, artist$27117, before$27119, x$27i11;
      set_text$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "title", "]"), "span"), ((x$27i11 = $B["map-ref"](item, "title", "")), ($B["string?"](x$27i11) ? x$27i11 : ($B["number?"](x$27i11) ? $B["number->string"](x$27i11) : ""))));
      (artist$27117 = part_in$27dom(root, $B["string-append"]("[data-p=", "artist", "]"), "a"));
      (album$27118 = part_in$27dom(root, $B["string-append"]("[data-p=", "album", "]"), "a"));
      set_text$21$27dom(artist$27117, artist_text);
      set_attribute$21$27dom(artist$27117, "href", artist_href);
      set_text$21$27dom(album$27118, album_text);
      set_attribute$21$27dom(album$27118, "href", album_href);
      (before$27119 = previous_of$27dom(album$27118));
      if ((before$27119) !== false) {
        return set_hidden$21$27dom(before$27119, $B["equal?"](album_text, ""));
      } else {
        return false;
      }
    });
    (load$27dom$27108 = function (item) {
      let at$27121, e$27122, or$27value$27125, or$27value$27126, p$27120, pictured$27124, src$27123, x$27i12, x$27i13, x$27i14, x$27i15, x$27i16, x$27i17, x$27i18, x$27i19, x$27i20, x$27i21, x$27i22, x$27i23, x$27i24, x$27i25, x$27i26, x$27i27, x$27i28, x$27i29, x$27i30;
      (p$27120 = film_of$27100(item));
      (at$27121 = ((e$27122 = ((x$27i12 = expected$27105()), $B["exact"]($B["floor"](real_of$27said(x$27i12))))), ((e$27122 > 0) ? e$27122 : 0)));
      (loaded$2792 = ((x$27i13 = $B["map-ref"](item, "id", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i13)))));
      (heard$2794 = false);
      ((p$27120) !== false ? ((live$2797 = (((x$27i14 = $B["map-ref"](p$27120, "ready", false)), ((x$27i14) !== false ? (((x$27i14 === $sym("null")) === false) ? (($B["equal?"](x$27i14, 0) === false) ? ($B["equal?"](x$27i14, "") === false) : false) : false) : false)) === false)), (offset$2793 = (live$2797 ? real_of$27said(at$27121) : 0.0)), set_source$21$27media(media$2785, (live$2797 ? $B["string-append"]("/live/", ((x$27i15 = $B["map-ref"](p$27120, "file", 0)), ($B["string?"](x$27i15) ? x$27i15 : ($B["number?"](x$27i15) ? $B["number->string"](x$27i15) : ""))), "?t=", $B["number->string"](at$27121), (((x$27i16 = $B["map-ref"](p$27120, "format", 0)), ((x$27i16) !== false ? (((x$27i16 === $sym("null")) === false) ? (($B["equal?"](x$27i16, 0) === false) ? ($B["equal?"](x$27i16, "") === false) : false) : false) : false)) ? $B["string-append"]("&format=", ((x$27i17 = $B["map-ref"](p$27120, "format", 0)), ($B["string?"](x$27i17) ? x$27i17 : ($B["number?"](x$27i17) ? $B["number->string"](x$27i17) : "")))) : "")) : ((x$27i18 = $B["map-ref"](p$27120, "source", "")), ($B["string?"](x$27i18) ? x$27i18 : ($B["number?"](x$27i18) ? $B["number->string"](x$27i18) : "")))))) : ((src$27123 = ((x$27i19 = $B["map-ref"](item, "src", "")), ($B["string?"](x$27i19) ? x$27i19 : ($B["number?"](x$27i19) ? $B["number->string"](x$27i19) : "")))), (live$2797 = ((x$27i20 = $B["map-ref"](item, "live", false)), ((x$27i20) !== false ? (((x$27i20 === $sym("null")) === false) ? (($B["equal?"](x$27i20, 0) === false) ? ($B["equal?"](x$27i20, "") === false) : false) : false) : false))), (offset$2793 = (live$2797 ? real_of$27said(at$27121) : 0.0)), set_source$21$27media(media$2785, (live$2797 ? $B["string-append"](src$27123, "?t=", $B["number->string"](at$27121)) : src$27123))));
      (((live$2797 === false) ? (at$27121 > 0) : false) ? on_once$27dom(media$2785, loadedmetadata$27media, function (e) {
        return seek$21$27media(media$2785, expected$27105());
      }) : false);
      ((pictured$27124 = ((or$27value$27125 = ((p$27120) !== false ? true : false)), (or$27value$27125 ? or$27value$27125 : $B["equal?"]($B["map-ref"](item, "kind", ""), "video")))), set_hidden$21$27dom(media$2785, ((or$27value$27126 = (pictured$27124 === false)), (or$27value$27126 ? or$27value$27126 : bar$2799))), set_hidden$21$27dom(art$2786, (pictured$27124 ? (bar$2799 === false) : false)));
      set_attribute$21$27dom(art$2786, "src", ((x$27i21 = $B["map-ref"](item, "art", "")), ($B["string?"](x$27i21) ? x$27i21 : ($B["number?"](x$27i21) ? $B["number->string"](x$27i21) : ""))));
      labels$21$27107(item, ((x$27i22 = $B["map-ref"](item, "artist", "")), ($B["string?"](x$27i22) ? x$27i22 : ($B["number?"](x$27i22) ? $B["number->string"](x$27i22) : ""))), $B["string-append"]("/artist/", ((x$27i23 = $B["map-ref"](item, "artist_id", "")), ($B["string?"](x$27i23) ? x$27i23 : ($B["number?"](x$27i23) ? $B["number->string"](x$27i23) : "")))), ((x$27i24 = $B["map-ref"](item, "album", "")), ($B["string?"](x$27i24) ? x$27i24 : ($B["number?"](x$27i24) ? $B["number->string"](x$27i24) : ""))), (((x$27i25 = $B["map-ref"](item, "album_id", 0)), ((x$27i25) !== false ? (((x$27i25 === $sym("null")) === false) ? (($B["equal?"](x$27i25, 0) === false) ? ($B["equal?"](x$27i25, "") === false) : false) : false) : false)) ? $B["string-append"]("/album/", ((x$27i26 = $B["map-ref"](item, "album_id", 0)), ($B["string?"](x$27i26) ? x$27i26 : ($B["number?"](x$27i26) ? $B["number->string"](x$27i26) : "")))) : "#"));
      media_session$21$27media(((x$27i27 = $B["map-ref"](item, "title", "")), ($B["string?"](x$27i27) ? x$27i27 : ($B["number?"](x$27i27) ? $B["number->string"](x$27i27) : ""))), ((x$27i28 = $B["map-ref"](item, "artist", "")), ($B["string?"](x$27i28) ? x$27i28 : ($B["number?"](x$27i28) ? $B["number->string"](x$27i28) : ""))), ((x$27i29 = $B["map-ref"](item, "album", "")), ($B["string?"](x$27i29) ? x$27i29 : ($B["number?"](x$27i29) ? $B["number->string"](x$27i29) : ""))), ((x$27i30 = $B["map-ref"](item, "art", "")), ($B["string?"](x$27i30) ? x$27i30 : ($B["number?"](x$27i30) ? $B["number->string"](x$27i30) : ""))));
      $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 3, options)(item, p$27120);
      return tracks_from$21$27tracks(media$2785, offset$2793);
    });
    (play_or_not$27109 = function () {
      let x$27i31;
      if (((x$27i31 = $B["map-ref"](told$27101(), "paused", false)), ((x$27i31) !== false ? (((x$27i31 === $sym("null")) === false) ? (($B["equal?"](x$27i31, 0) === false) ? ($B["equal?"](x$27i31, "") === false) : false) : false) : false))) {
        return pause$21$27media(media$2785);
      } else {
        return play_then$21$27media(media$2785, function () {
          return set_hidden$21$27dom(start$2788, true);
        }, function () {
          return set_hidden$21$27dom(start$2788, false);
        });
      }
    });
    (render$27110 = function () {
      let how$27136, item$27127, item$27i32, kind$2783$27i33, me$27131, n$27128, names$27132, off$27129, or$27value$2784$27i34, others$27133, players$27130, repeat$27135, shuffle$27134, title$27137, x$27i35, x$27i36, x$27i37, x$27i38, x$27i39, x$27i40, x$27i41, x$27i43, x$27i44, x$27i45, x$27i46;
      (item$27127 = current$27104());
      (n$27128 = $B["vector-length"](items$27102()));
      set_text$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "count", "]"), "span"), ((n$27128 === 0) ? "" : ((n$27128 === 1) ? "1 item" : $B["string-append"]($B["number->string"](n$27128), " items"))));
      ((item$27127 === false) ? ((loaded$2792 = 0), pause$21$27media(media$2785), clear_source$21$27media(media$2785), set_text$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "title", "]"), "span"), "Nothing playing")) : ((((item$27i32 = item$27127), ((kind$2783$27i33 = $B["map-ref"](item$27i32, "kind", "")), ((or$27value$2784$27i34 = $B["equal?"](kind$2783$27i33, "film")), (or$27value$2784$27i34 ? or$27value$2784$27i34 : $B["equal?"](kind$2783$27i33, "episode"))))) ? (film_of$27100(item$27127) === false) : false) ? (($B["equal?"]($B["map-ref"](item$27127, "id", 0), loaded$2792) ? false : ((loaded$2792 = ((x$27i35 = $B["map-ref"](item$27127, "id", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i35))))), pause$21$27media(media$2785), clear_source$21$27media(media$2785), set_hidden$21$27dom(media$2785, true), set_hidden$21$27dom(art$2786, false), set_attribute$21$27dom(art$2786, "src", ((x$27i36 = $B["map-ref"](item$27127, "art", "")), ($B["string?"](x$27i36) ? x$27i36 : ($B["number?"](x$27i36) ? $B["number->string"](x$27i36) : "")))), labels$21$27107(item$27127, ((x$27i37 = $B["map-ref"](item$27127, "label", "")), ($B["string?"](x$27i37) ? x$27i37 : ($B["number?"](x$27i37) ? $B["number->string"](x$27i37) : ""))), ((x$27i38 = $B["map-ref"](item$27127, "src", "")), ($B["string?"](x$27i38) ? x$27i38 : ($B["number?"](x$27i38) ? $B["number->string"](x$27i38) : ""))), "", "#"))), set_text$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "at", "]"), "span"), clock$27clock(expected$27105())), set_text$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "length", "]"), "span"), clock$27clock(real_of$27said($B["map-ref"](item$27127, "duration", 0)))), (dragging$2795 ? false : (set_attribute$21$27dom(seek$2787, "max", $B["number->string"](((x$27i39 = $B["map-ref"](item$27127, "duration", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i39)))))), set_field$21$27dom(seek$2787, $B["number->string"](((x$27i40 = expected$27105()), $B["exact"]($B["floor"](real_of$27said(x$27i40))))))))) : (($B["equal?"]($B["map-ref"](item$27127, "id", 0), loaded$2792) === false) ? (load$27dom$27108(item$27127), play_or_not$27109()) : (play_or_not$27109(), ((off$27129 = (position$27106() - expected$27105())), (((((x$27i41 = $B["map-ref"](told$27101(), "paused", false)), ((x$27i41) !== false ? (((x$27i41 === $sym("null")) === false) ? (($B["equal?"](x$27i41, 0) === false) ? ($B["equal?"](x$27i41, "") === false) : false) : false) : false)) === false) ? (media_ready$3f$27media(media$2785) ? (((off$27129 < 0.0) ? (0.0 - off$27129) : off$27129) > (live$2797 ? 3.0 : 1.0)) : false) : false) ? (live$2797 ? (load$27dom$27108(item$27127), play_or_not$27109()) : seek$21$27media(media$2785, expected$27105())) : false))))));
      ((players$27130 = $B["map-ref"](told$27101(), "players", $B["vector"]())), (me$27131 = browser_id$27socket()), (names$27132 = function (i) {
        let x$27i42;
        for (;;) {
          if ((i >= $B["vector-length"](players$27130))) {
            return null;
          } else {
            if ($B["equal?"]($B["map-ref"]($B["vector-ref"](players$27130, i), "id", ""), me$27131)) {
              const $t0 = (i + 1);
              i = $t0;
              continue;
            } else {
              return $B["cons"](((x$27i42 = $B["map-ref"]($B["vector-ref"](players$27130, i), "name", "")), ($B["string?"](x$27i42) ? x$27i42 : ($B["number?"](x$27i42) ? $B["number->string"](x$27i42) : ""))), names$27132((i + 1)));
            }
          }
        }
      }), ((others$27133 = ($B["vector?"](players$27130) ? names$27132(0) : null)), set_text$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "note", "]"), "span"), ($B["null?"](others$27133) ? "" : $B["string-append"]("Also playing on: ", join_names$27player(others$27133))))));
      set_hidden$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "play", "]"), "button"), (((x$27i43 = $B["map-ref"](told$27101(), "paused", false)), ((x$27i43) !== false ? (((x$27i43 === $sym("null")) === false) ? (($B["equal?"](x$27i43, 0) === false) ? ($B["equal?"](x$27i43, "") === false) : false) : false) : false)) === false));
      set_hidden$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "pause", "]"), "button"), ((x$27i44 = $B["map-ref"](told$27101(), "paused", false)), ((x$27i44) !== false ? (((x$27i44 === $sym("null")) === false) ? (($B["equal?"](x$27i44, 0) === false) ? ($B["equal?"](x$27i44, "") === false) : false) : false) : false)));
      ((shuffle$27134 = query_in$27dom(root, "[data-player=shuffle]")), (repeat$27135 = query_in$27dom(root, "[data-player=repeat]")), (how$27136 = ((x$27i45 = $B["map-ref"](told$27101(), "repeat", "off")), ($B["string?"](x$27i45) ? x$27i45 : ($B["number?"](x$27i45) ? $B["number->string"](x$27i45) : "")))), ((shuffle$27134) !== false ? toggle_class$21$27dom(shuffle$27134, "on", ((x$27i46 = $B["map-ref"](told$27101(), "shuffle", false)), ((x$27i46) !== false ? (((x$27i46 === $sym("null")) === false) ? (($B["equal?"](x$27i46, 0) === false) ? ($B["equal?"](x$27i46, "") === false) : false) : false) : false))) : false), ((repeat$27135) !== false ? ((title$27137 = $B["string-append"]("Repeat: ", ($B["equal?"](how$27136, "one") ? "this one" : how$27136))), toggle_class$21$27dom(repeat$27135, "on", ($B["equal?"](how$27136, "off") === false)), set_title$21$27dom(repeat$27135, title$27137), set_attribute$21$27dom(repeat$27135, "aria-label", title$27137)) : false));
      return list_items$27112();
    });
    (row$21$27111 = function (box, item, i) {
      let a$27150, act$21$27145, acts$27142, art$27143, kind$27144, n$27148, pic$27149, row$27138, sub$27141, tile$27147, title$27140, words$27139, x$27i47, x$27i48, x$27i49, x$27i50, x$27i51, x$27i52, x$27i53;
      (row$27138 = make_element$27dom("div"));
      (words$27139 = make_element$27dom("div"));
      (title$27140 = make_element$27dom("div"));
      (sub$27141 = make_element$27dom("div"));
      (acts$27142 = make_element$27dom("div"));
      (art$27143 = ((x$27i47 = $B["map-ref"](item, "art", "")), ($B["string?"](x$27i47) ? x$27i47 : ($B["number?"](x$27i47) ? $B["number->string"](x$27i47) : ""))));
      (kind$27144 = $B["map-ref"](item, "kind", ""));
      (act$21$27145 = function (name, mark, label) {
        let b$27146;
        (b$27146 = make_element$27dom("button"));
        set_attribute$21$27dom(b$27146, "type", "button");
        set_attribute$21$27dom(b$27146, "data-act", name);
        set_text$21$27dom(b$27146, mark);
        set_title$21$27dom(b$27146, label);
        set_attribute$21$27dom(b$27146, "aria-label", label);
        return append$21$27dom(acts$27142, b$27146);
      });
      set_class$21$27dom(row$27138, ((i === $B["map-ref"](told$27101(), "at", 0)) ? "queue-row now" : "queue-row"));
      set_attribute$21$27dom(row$27138, "data-item", ((x$27i48 = $B["map-ref"](item, "id", 0)), ($B["string?"](x$27i48) ? x$27i48 : ($B["number?"](x$27i48) ? $B["number->string"](x$27i48) : ""))));
      ($B["equal?"](art$27143, "") ? ((tile$27147 = make_element$27dom("div")), (n$27148 = (((x$27i49 = $B["map-ref"](item, "song", 0)), ((x$27i49) !== false ? (((x$27i49 === $sym("null")) === false) ? (($B["equal?"](x$27i49, 0) === false) ? ($B["equal?"](x$27i49, "") === false) : false) : false) : false)) ? ((x$27i50 = $B["map-ref"](item, "song", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i50)))) : ((x$27i51 = $B["map-ref"](item, "id", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i51)))))), set_class$21$27dom(tile$27147, "queue-tile"), set_style$21$27dom(tile$27147, "background", $B["string-append"]("hsl(", $B["number->string"]($B["modulo"]((n$27148 * 47), 360)), ", 38%, 30%)")), append$21$27dom(row$27138, tile$27147)) : ((pic$27149 = make_element$27dom("img")), set_attribute$21$27dom(pic$27149, "src", art$27143), set_attribute$21$27dom(pic$27149, "alt", ""), set_attribute$21$27dom(pic$27149, "loading", "lazy"), append$21$27dom(row$27138, pic$27149)));
      set_style$21$27dom(words$27139, "min-width", "0");
      set_class$21$27dom(title$27140, "queue-title");
      set_text$21$27dom(title$27140, $B["string-append"](((x$27i52 = $B["map-ref"](item, "title", "")), ($B["string?"](x$27i52) ? x$27i52 : ($B["number?"](x$27i52) ? $B["number->string"](x$27i52) : ""))), ($B["equal?"](kind$27144, "video") ? "  (video)" : ($B["equal?"](kind$27144, "film") ? "  (film)" : ""))));
      set_class$21$27dom(sub$27141, "queue-sub");
      set_text$21$27dom(sub$27141, $B["string-append"](((a$27150 = ((x$27i53 = $B["map-ref"](item, "artist", "")), ($B["string?"](x$27i53) ? x$27i53 : ($B["number?"](x$27i53) ? $B["number->string"](x$27i53) : "")))), ($B["equal?"](a$27150, "") ? "" : $B["string-append"](a$27150, " \xc2\xb7 "))), clock$27clock(real_of$27said($B["map-ref"](item, "duration", 0)))));
      append$21$27dom(words$27139, title$27140);
      append$21$27dom(words$27139, sub$27141);
      act$21$27145("up", "\xe2\x96\xb2", "Up");
      act$21$27145("down", "\xe2\x96\xbc", "Down");
      act$21$27145("remove", "\xe2\x9c\x95", "Remove");
      append$21$27dom(row$27138, words$27139);
      append$21$27dom(row$27138, acts$27142);
      return append$21$27dom(box, row$27138);
    });
    (list_items$27112 = function () {
      let all$27152, box$27151, each$27157, ids$27153, key$27154, or$27value$27155, p$27156, x$27i55;
      (box$27151 = query_in$27dom(root, "[data-p=items]"));
      (all$27152 = items$27102());
      (ids$27153 = function (i) {
        let x$27i54;
        if ((i >= $B["vector-length"](all$27152))) {
          return "";
        } else {
          return $B["string-append"](",", ((x$27i54 = $B["map-ref"]($B["vector-ref"](all$27152, i), "id", 0)), ($B["string?"](x$27i54) ? x$27i54 : ($B["number?"](x$27i54) ? $B["number->string"](x$27i54) : ""))), ids$27153((i + 1)));
        }
      });
      (key$27154 = $B["string-append"](((x$27i55 = $B["map-ref"](told$27101(), "at", 0)), ($B["string?"](x$27i55) ? x$27i55 : ($B["number?"](x$27i55) ? $B["number->string"](x$27i55) : ""))), ":", ids$27153(0)));
      if (((or$27value$27155 = (box$27151 === false)), (or$27value$27155 ? or$27value$27155 : $B["equal?"](key$27154, listed$2796)))) {
        return false;
      } else {
        (listed$2796 = key$27154);
        clear$21$27dom(box$27151);
        if (($B["vector-length"](all$27152) === 0)) {
          (p$27156 = make_element$27dom("p"));
          set_style$21$27dom(p$27156, "color", "var(--muted, #888)");
          set_text$21$27dom(p$27156, "Empty. Play an album, an artist or a song from Music, or add one with +.");
          return append$21$27dom(box$27151, p$27156);
        } else {
          (each$27157 = function (i) {
            for (;;) {
              if ((i < $B["vector-length"](all$27152))) {
                row$21$27111(box$27151, $B["vector-ref"](all$27152, i), i);
                const $t0 = (i + 1);
                i = $t0;
                continue;
              } else {
                return false;
              }
            }
          });
          return each$27157(0);
        }
      }
    });
    (queues$21$27113 = function (l) {
      let each$27159, select$27158, x$27i59;
      (select$27158 = query_in$27dom(root, "[data-p=queue]"));
      if ((select$27158) !== false) {
        clear$21$27dom(select$27158);
        ((each$27159 = function (i) {
          let o$27161, q$27160, x$27i56, x$27i57, x$27i58;
          for (;;) {
            if ((i < $B["vector-length"](l))) {
              (q$27160 = $B["vector-ref"](l, i));
              (o$27161 = make_element$27dom("option"));
              set_attribute$21$27dom(o$27161, "value", ((x$27i56 = $B["map-ref"](q$27160, "id", 0)), ($B["string?"](x$27i56) ? x$27i56 : ($B["number?"](x$27i56) ? $B["number->string"](x$27i56) : ""))));
              set_text$21$27dom(o$27161, $B["string-append"](((x$27i57 = $B["map-ref"](q$27160, "name", "")), ($B["string?"](x$27i57) ? x$27i57 : ($B["number?"](x$27i57) ? $B["number->string"](x$27i57) : ""))), " (", ((x$27i58 = $B["map-ref"](q$27160, "n", 0)), ($B["string?"](x$27i58) ? x$27i58 : ($B["number?"](x$27i58) ? $B["number->string"](x$27i58) : ""))), ")"));
              append$21$27dom(select$27158, o$27161);
              const $t0 = (i + 1);
              i = $t0;
              continue;
            } else {
              return false;
            }
          }
        }), each$27159(0));
        if ((state$2790) !== false) {
          return set_field$21$27dom(select$27158, ((x$27i59 = $B["map-ref"](told$27101(), "id", 0)), ($B["string?"](x$27i59) ? x$27i59 : ($B["number?"](x$27i59) ? $B["number->string"](x$27i59) : ""))));
        } else {
          return false;
        }
      } else {
        return false;
      }
    });
    (wake$27114 = function (queue) {
      let msg$27i60;
      (asleep$2798 = false);
      (wanted$2789 = queue);
      (loaded$2792 = 0);
      (listed$2796 = "");
      $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 4, options)();
      (msg$27i60 = $B["map-of"]("type", "player", "queue", wanted$2789));
      if ((open_socket$27socket) !== false) {
        return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i60));
      } else {
        return false;
      }
    });
    (sleep$27115 = function () {
      let msg$27i61;
      (asleep$2798 = true);
      (state$2790 = false);
      (loaded$2792 = 0);
      pause$21$27media(media$2785);
      clear_source$21$27media(media$2785);
      $B["%record-ref"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", 5, options)();
      (msg$27i61 = $B["map-of"]("type", "player", "stop", true));
      if ((open_socket$27socket) !== false) {
        return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i61));
      } else {
        return false;
      }
    });
    (number_in$27116 = function (e) {
      let x$27i62;
      (x$27i62 = $B["string->number"](value_of$27dom(e)));
      return $B["exact"]($B["floor"](real_of$27said(x$27i62)));
    });
    ((handler$27i64 = function (text, m) {
      let msg$27i63;
      if (asleep$2798) {
        return false;
      } else {
        (msg$27i63 = $B["map-of"]("type", "player", "queue", wanted$2789));
        if ((open_socket$27socket) !== false) {
          return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i63));
        } else {
          return false;
        }
      }
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "you", $B["append"]($B["map-ref"](handlers$27socket, "you", null), $listFromEnd(handler$27i64)))));
    ((handler$27i65 = function (text, m) {
      return queues$21$27113($B["map-ref"](m, "queues", $B["vector"]()));
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "queues", $B["append"]($B["map-ref"](handlers$27socket, "queues", null), $listFromEnd(handler$27i65)))));
    ((handler$27i67 = function (text, m) {
      let or$27value$27162, x$27i66;
      if ((((or$27value$27162 = asleep$2798), (or$27value$27162 ? or$27value$27162 : ((wanted$2789 > 0) ? ($B["equal?"]($B["map-ref"](m, "id", 0), wanted$2789) === false) : false)))) !== false) {
        return false;
      } else {
        (wanted$2789 = ((x$27i66 = $B["map-ref"](m, "id", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i66)))));
        (queue_now$27player = wanted$2789);
        (state$2790 = m);
        (received$2791 = now_ms$27page());
        set_field$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "queue", "]"), "select"), $B["number->string"](wanted$2789));
        ((($B["equal?"](path$27page(), "/music/player") ? (bar$2799 === false) : false)) !== false ? replace_address$21$27page($B["string-append"]("/music/player?", query_with$27page("queue", $B["number->string"](wanted$2789)))) : false);
        return render$27110();
      }
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "queue", $B["append"]($B["map-ref"](handlers$27socket, "queue", null), $listFromEnd(handler$27i67)))));
    ((handler$27i70 = function (text, m) {
      let msg$27i69, x$27i68;
      if (asleep$2798) {
        return false;
      } else {
        (wanted$2789 = ((x$27i68 = $B["map-ref"](m, "queue", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i68)))));
        (msg$27i69 = $B["map-of"]("type", "player", "queue", wanted$2789));
        if ((open_socket$27socket) !== false) {
          return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i69));
        } else {
          return false;
        }
      }
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "queue-made", $B["append"]($B["map-ref"](handlers$27socket, "queue-made", null), $listFromEnd(handler$27i70)))));
    ((select$27163 = part_in$27dom(root, $B["string-append"]("[data-p=", "queue", "]"), "select")), on$27dom(select$27163, change$27dom, function (e) {
      let msg$27i71;
      (wanted$2789 = number_in$27116(select$27163));
      (loaded$2792 = 0);
      (msg$27i71 = $B["map-of"]("type", "player", "queue", wanted$2789));
      if ((open_socket$27socket) !== false) {
        return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i71));
      } else {
        return false;
      }
    }));
    on$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "new", "]"), "button"), click$27dom, function (e) {
      let msg$27i72, name$27164;
      (name$27164 = ask$27page("The new queue's name", ""));
      if ((name$27164) !== false) {
        (msg$27i72 = $B["map-of"]("type", "queue", "op", "new", "name", name$27164));
        if ((open_socket$27socket) !== false) {
          return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i72));
        } else {
          return false;
        }
      } else {
        return false;
      }
    });
    on$27dom(root, click$27dom, function (e) {
      let act$27169, all$27170, button$27168, control$27165, find$27172, item$27167, place$27171, row$27166, x$27i73;
      (control$27165 = closest_of$27dom(e, "[data-player]"));
      if ((control$27165) !== false) {
        return send$27103(data_of$27dom(control$27165, "player"), null);
      } else {
        (row$27166 = closest_of$27dom(e, ".queue-row"));
        if ((((row$27166) !== false ? state$2790 : false)) !== false) {
          (item$27167 = ((x$27i73 = $B["string->number"](data_of$27dom(row$27166, "item"))), $B["exact"]($B["floor"](real_of$27said(x$27i73)))));
          (button$27168 = closest_of$27dom(e, "[data-act]"));
          (act$27169 = ((button$27168) !== false ? data_of$27dom(button$27168, "act") : ""));
          (all$27170 = items$27102());
          (place$27171 = ((find$27172 = function (i) {
            for (;;) {
              if ((i >= $B["vector-length"](all$27170))) {
                return -1;
              } else {
                if ($B["equal?"]($B["map-ref"]($B["vector-ref"](all$27170, i), "id", 0), item$27167)) {
                  return i;
                } else {
                  const $t0 = (i + 1);
                  i = $t0;
                  continue;
                }
              }
            }
          }), find$27172(0)));
          if ($B["equal?"](act$27169, "remove")) {
            return send$27103("remove", $listFromEnd($B["cons"]("item", item$27167)));
          } else {
            if (($B["equal?"](act$27169, "up") ? (place$27171 > 0) : false)) {
              return send$27103("move", $listFromEnd($B["cons"]("to", (place$27171 - 1)), $B["cons"]("item", item$27167)));
            } else {
              if (($B["equal?"](act$27169, "down") ? (place$27171 < ($B["vector-length"](all$27170) - 1)) : false)) {
                return send$27103("move", $listFromEnd($B["cons"]("to", (place$27171 + 1)), $B["cons"]("item", item$27167)));
              } else {
                if ($B["equal?"](act$27169, "")) {
                  return send$27103("jump", $listFromEnd($B["cons"]("item", item$27167)));
                } else {
                  return false;
                }
              }
            }
          }
        } else {
          return false;
        }
      }
    });
    on$27dom(start$2788, click$27dom, function (e) {
      return play_then$21$27media(media$2785, function () {
        return set_hidden$21$27dom(start$2788, true);
      }, function () {
        return false;
      });
    });
    on$27dom(media$2785, ended$27media, function (e) {
      let item$27173;
      (item$27173 = current$27104());
      if ((((item$27173) !== false ? (asleep$2798 === false) : false)) !== false) {
        return send$27103("ended", $listFromEnd($B["cons"]("item", $B["map-ref"](item$27173, "id", 0))));
      } else {
        return false;
      }
    });
    on$27dom(media$2785, timeupdate$27media, function (e) {
      let at$27175, d$27178, half$27177, item$27174, length$27176, x$27i74, x$27i75, x$27i76;
      (item$27174 = current$27104());
      if ((((item$27174) !== false ? (asleep$2798 === false) : false)) !== false) {
        (at$27175 = position$27106());
        (length$27176 = ((d$27178 = real_of$27said($B["map-ref"](item$27174, "duration", 0))), ((d$27178 > 0.0) ? d$27178 : media_duration$27media(media$2785))));
        (half$27177 = (length$27176 / 2.0));
        (((heard$2794 === false) ? (((x$27i74 = $B["map-ref"](item$27174, "song", 0)), ((x$27i74) !== false ? (((x$27i74 === $sym("null")) === false) ? (($B["equal?"](x$27i74, 0) === false) ? ($B["equal?"](x$27i74, "") === false) : false) : false) : false)) ? (at$27175 > ((half$27177 < 240.0) ? half$27177 : 240.0)) : false) : false) ? ((heard$2794 = true), send$27103("heard", $listFromEnd($B["cons"]("song", $B["map-ref"](item$27174, "song", 0))))) : false);
        (dragging$2795 ? false : (set_attribute$21$27dom(seek$2787, "max", $B["number->string"](((x$27i75 = length$27176), $B["exact"]($B["floor"](real_of$27said(x$27i75)))))), set_field$21$27dom(seek$2787, $B["number->string"](((x$27i76 = at$27175), $B["exact"]($B["floor"](real_of$27said(x$27i76))))))));
        set_text$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "at", "]"), "span"), clock$27clock((dragging$2795 ? real_of$27said(number_in$27116(seek$2787)) : at$27175)));
        return set_text$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "length", "]"), "span"), clock$27clock(length$27176));
      } else {
        return false;
      }
    });
    on$27dom(seek$2787, input$27dom, function (e) {
      (dragging$2795 = true);
      return set_text$21$27dom(part_in$27dom(root, $B["string-append"]("[data-p=", "at", "]"), "span"), clock$27clock(real_of$27said(number_in$27116(seek$2787))));
    });
    on$27dom(seek$2787, change$27dom, function (e) {
      (dragging$2795 = false);
      return send$27103("seek", $listFromEnd($B["cons"]("value", number_in$27116(seek$2787))));
    });
    ((volume$27media$27179 = part_in$27dom(root, $B["string-append"]("[data-p=", "volume", "]"), "input")), on$27dom(volume$27media$27179, input$27dom, function (e) {
      return set_volume$21$27media(media$2785, (real_of$27said(number_in$27116(volume$27media$27179)) / 100.0));
    }));
    on_media_key$27media("play", function () {
      if (asleep$2798) {
        return false;
      } else {
        return send$27103("toggle", null);
      }
    });
    on_media_key$27media("pause", function () {
      if (asleep$2798) {
        return false;
      } else {
        return send$27103("toggle", null);
      }
    });
    on_media_key$27media("nexttrack", function () {
      if (asleep$2798) {
        return false;
      } else {
        return send$27103("next", null);
      }
    });
    on_media_key$27media("previoustrack", function () {
      if (asleep$2798) {
        return false;
      } else {
        return send$27103("prev", null);
      }
    });
    every$27page(2000, function () {
      let x$27i77;
      if ((((asleep$2798 === false) ? ((state$2790) !== false ? ((((x$27i77 = $B["map-ref"](told$27101(), "paused", false)), ((x$27i77) !== false ? (((x$27i77 === $sym("null")) === false) ? (($B["equal?"](x$27i77, 0) === false) ? ($B["equal?"](x$27i77, "") === false) : false) : false) : false)) === false) ? current$27104() : false) : false) : false)) !== false) {
        return render$27110();
      } else {
        return false;
      }
    });
    (wake$27i78 = wake$27114);
    (sleep$27i79 = sleep$27115);
    (send$27i80 = send$27103);
    (position$27i81 = position$27106);
    (current$27i82 = current$27104);
    (playing$3f$27i83 = function () {
      return (asleep$2798 === false);
    });
    (queue$27i84 = function () {
      return wanted$2789;
    });
    (state$27i85 = function () {
      return state$2790;
    });
    (reload$27i86 = function () {
      (loaded$2792 = 0);
      if ((((state$2790) !== false ? (asleep$2798 === false) : false)) !== false) {
        return render$27110();
      } else {
        return false;
      }
    });
    (media$27i87 = media$2785);
    return $B["%record-make"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", wake$27i78, sleep$27i79, send$27i80, position$27i81, current$27i82, playing$3f$27i83, queue$27i84, state$27i85, reload$27i86, media$27i87);
  });
  (note$27ui = function (words) {
    let n$27180;
    (n$27180 = make_element$27dom("div"));
    set_class$21$27dom(n$27180, "music-note");
    set_text$21$27dom(n$27180, words);
    append$21$27dom(body$27dom(), n$27180);
    after$27page(2500, function () {
      return remove$21$27dom(n$27180);
    });
    return false;
  });
  (choose$27ui = function (title, choices) {
    let d$27181, each$27184, heading$27182, option$27183;
    (d$27181 = make_element$27dom("dialog"));
    (heading$27182 = make_element$27dom("h2"));
    set_class$21$27dom(d$27181, "reel-where");
    set_text$21$27dom(heading$27182, title);
    append$21$27dom(d$27181, heading$27182);
    (option$27183 = function (label, act, $class) {
      let b$27185;
      (b$27185 = make_element$27dom("button"));
      set_text$21$27dom(b$27185, label);
      ($B["equal?"]($class, "") ? false : set_class$21$27dom(b$27185, $class));
      on$27dom(b$27185, click$27dom, function (e) {
        close_dialog$21$27dom(d$27181);
        return act();
      });
      return append$21$27dom(d$27181, b$27185);
    });
    (each$27184 = function (l) {
      for (;;) {
        if ($B["null?"](l)) {
          return true;
        } else {
          option$27183($B["car"]($B["car"](l)), $B["cdr"]($B["car"](l)), "");
          const $t0 = $B["cdr"](l);
          l = $t0;
          continue;
        }
      }
    });
    each$27184(choices);
    option$27183("Cancel", function () {
      return false;
    }, "reel-cancel");
    on$27dom(d$27181, close$27dom, function (e) {
      return remove$21$27dom(d$27181);
    });
    append$21$27dom(body$27dom(), d$27181);
    return show_modal$21$27dom(d$27181);
  });
  (pending$27playlist = false);
  (choices$27playlist = function (what, playlists, i, out) {
    let p$27186;
    if ((i < 0)) {
      return out;
    } else {
      (p$27186 = $B["vector-ref"](playlists, i));
      return choices$27playlist(what, playlists, (i - 1), $B["cons"]($B["cons"]($B["string-append"]($B["map-ref"](p$27186, "name"), $B["string-append"](" (", $B["string-append"]($B["number->string"]($B["map-ref"](p$27186, "n", 0)), ")"))), function () {
        let msg$27i88$27i90, playlist$27i89;
        (playlist$27i89 = $B["map-ref"](p$27186, "id"));
        (msg$27i88$27i90 = $B["map-of"]("type", "playlist", "op", "add", "playlist", playlist$27i89, "what", $B["map-ref"](what, "what"), "id", $B["map-ref"](what, "id")));
        if ((open_socket$27socket) !== false) {
          return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i88$27i90));
        } else {
          return false;
        }
      }), out));
    }
  });
  (new_playlist$27playlist = function (what) {
    let msg$27i91, name$27187;
    (name$27187 = ask$27page("The new playlist's name", ""));
    if ((name$27187) !== false) {
      (msg$27i91 = $B["map-of"]("type", "playlist", "op", "new", "name", name$27187, "what", $B["map-ref"](what, "what"), "id", $B["map-ref"](what, "id")));
      if ((open_socket$27socket) !== false) {
        return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i91));
      } else {
        return false;
      }
    } else {
      return false;
    }
  });
  (playlists_add$27playlist = function () {
    let handler$27i93, handler$27i94, save$27191;
    on_document$27dom(click$27dom, function (e) {
      let b$27188, msg$27i92, n$27189;
      (b$27188 = closest_of$27dom(e, "[data-playlist-add]"));
      if ((b$27188) !== false) {
        prevent_default$21$27dom(e);
        (pending$27playlist = $B["map-of"]("what", data_of$27dom(b$27188, "playlist-add"), "id", ((n$27189 = $B["string->number"](data_of$27dom(b$27188, "id"))), ((n$27189) !== false ? n$27189 : 0))));
        if (((msg$27i92 = $B["map-of"]("type", "playlist", "op", "list")), ((open_socket$27socket) !== false ? socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i92)) : false))) {
          return false;
        } else {
          return note$27ui("Not connected to HazelFlix just now: try again in a moment.");
        }
      } else {
        return false;
      }
    });
    ((handler$27i93 = function (text, m) {
      let what$27190;
      (what$27190 = pending$27playlist);
      if ((what$27190) !== false) {
        return choose$27ui("Add to a playlist", $B["append"](choices$27playlist(what$27190, $B["map-ref"](m, "playlists", $B["vector"]()), ($B["vector-length"]($B["map-ref"](m, "playlists", $B["vector"]())) - 1), null), $listFromEnd($B["cons"]("New playlist\xe2\x80\xa6", function () {
          return new_playlist$27playlist(what$27190);
        }))));
      } else {
        return false;
      }
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "playlists", $B["append"]($B["map-ref"](handlers$27socket, "playlists", null), $listFromEnd(handler$27i93)))));
    ((handler$27i94 = function (text, m) {
      (pending$27playlist = false);
      return note$27ui($B["string-append"]((($B["map-ref"](m, "n", 1) === 1) ? "Added to " : $B["string-append"]($B["number->string"]($B["map-ref"](m, "n", 1)), " added to ")), $B["string-append"]($B["map-ref"](m, "name", ""), ".")));
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "playlist-added", $B["append"]($B["map-ref"](handlers$27socket, "playlist-added", null), $listFromEnd(handler$27i94)))));
    (save$27191 = by_id$27dom("player-save"));
    if ((save$27191) !== false) {
      return on$27dom(save$27191, click$27dom, function (e) {
        let msg$27i95, name$27192, queue$27193;
        (name$27192 = ask$27page("The playlist's name", ""));
        (queue$27193 = queue_now$27player);
        if (((name$27192) !== false ? (queue$27193 > 0) : false)) {
          (msg$27i95 = $B["map-of"]("type", "playlist", "op", "new", "name", name$27192, "what", "queue", "id", queue$27193));
          if ((open_socket$27socket) !== false) {
            return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i95));
          } else {
            return false;
          }
        } else {
          return false;
        }
      });
    } else {
      return false;
    }
  });
  (pop_out$27playlist = function () {
    let buttons$27194, each$27195;
    (query_has$3f$27page("popout") ? ((buttons$27194 = query_all$27dom("[data-popout]")), (each$27195 = function (i) {
      for (;;) {
        if ((i < $B["vector-length"](buttons$27194))) {
          set_hidden$21$27dom($B["vector-ref"](buttons$27194, i), true);
          const $t0 = (i + 1);
          i = $t0;
          continue;
        } else {
          return false;
        }
      }
    }), each$27195(0)) : false);
    return on_document$27dom(click$27dom, function (e) {
      let b$27196, q$27199, queue$27197, w$27198;
      (b$27196 = closest_of$27dom(e, "[data-popout]"));
      if ((b$27196) !== false) {
        (queue$27197 = ((q$27199 = queue_now$27player), ((q$27199 > 0) ? q$27199 : $B["map-ref"](self$27socket, "queue", 0))));
        (w$27198 = open_window$27page($B["string-append"]("/music/player?popout=1", ((queue$27197 > 0) ? $B["string-append"]("&queue=", $B["number->string"](queue$27197)) : "")), "hazelflix-player", "popup,width=460,height=780"));
        prevent_default$21$27dom(e);
        if ((w$27198 === false)) {
          return alert$21$27page("The browser didn't open the window: allow pop-ups for HazelFlix.");
        } else {
          focus_window$21$27page(w$27198);
          if (($B["equal?"](path$27page(), "/music/player") ? (query_has$3f$27page("popout") === false) : false)) {
            return go$21$27page("/music");
          } else {
            return false;
          }
        }
      } else {
        return false;
      }
    });
  });
  (number_of$27film = function (e, name) {
    let n$27200;
    (n$27200 = $B["string->number"](data_of$27dom(e, name)));
    if ((n$27200) !== false) {
      return $theReal((n$27200 + 0.0));
    } else {
      return 0.0;
    }
  });
  (film_plays$27film = function () {
    let video$27201;
    (video$27201 = media_by_id$27media("player"));
    if ((video$27201) !== false) {
      return plays$27film(video$27201);
    } else {
      return false;
    }
  });
  (plays$27film = function (video) {
    let dragging$27217, duration$27205, f$27208, file$27203, film$27202, format$27204, live$27206, offset$27207, position$27209, report$27210, seek$27215, show$27218, start$27213, time$27216;
    (film$27202 = data_of$27dom(video, "film"));
    (file$27203 = data_of$27dom(video, "file"));
    (format$27204 = ((f$27208 = data_of$27dom(video, "format")), ($B["equal?"](f$27208, "") ? "0" : f$27208)));
    (duration$27205 = number_of$27film(video, "duration"));
    (live$27206 = $B["equal?"](data_of$27dom(video, "live"), "1"));
    (offset$27207 = (live$27206 ? number_of$27film(video, "start") : 0.0));
    (position$27209 = function () {
      return (offset$27207 + media_time$27media(video));
    });
    (report$27210 = function (going) {
      let at$27211, length$27212, msg$27i98, x$27i96, x$27i97;
      (at$27211 = ((x$27i96 = position$27209()), ($B["round"]((10.0 * x$27i96)) / 10.0)));
      (length$27212 = ((x$27i97 = ((duration$27205 > 0.0) ? duration$27205 : media_duration$27media(video))), ($B["round"]((10.0 * x$27i97)) / 10.0)));
      if (((going === false) ? ((msg$27i98 = $B["map-of"]("type", "progress", "film", $B["string->number"](film$27202), "file", $B["string->number"](file$27203), "position", at$27211, "duration", length$27212)), ((open_socket$27socket) !== false ? socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i98)) : false)) : false)) {
        return false;
      } else {
        return post_form$21$27fetch("/progress", $B["string-append"]("film=", encode_component$27page(film$27202), "&file=", encode_component$27page(file$27203), "&position=", $realText(at$27211), "&duration=", $realText(length$27212)));
      }
    });
    ((live$27206 === false) ? ((start$27213 = number_of$27film(video, "start")), ((start$27213 > 0.0) ? on_once$27dom(video, loadedmetadata$27media, function (e) {
      return seek$21$27media(video, start$27213);
    }) : false)) : false);
    (live$27206 ? tracks_from$21$27tracks(video, offset$27207) : false);
    every$27page(10000, function () {
      if (media_paused$3f$27media(video)) {
        return false;
      } else {
        return report$27210(false);
      }
    });
    on$27dom(video, pause$27media, function (e) {
      return report$27210(false);
    });
    on$27dom(video, ended$27media, function (e) {
      let next$27214;
      report$27210(false);
      (next$27214 = data_of$27dom(video, "next"));
      if ($B["equal?"](next$27214, "")) {
        return false;
      } else {
        return after$27page(1500, function () {
          return go$21$27page(next$27214);
        });
      }
    });
    on_window$27page(pagehide$27page, function (e) {
      return report$27210(true);
    });
    if (live$27206) {
      (seek$27215 = by_id$27dom("live-seek"));
      (time$27216 = by_id$27dom("live-time"));
      (dragging$27217 = false);
      (show$27218 = function (s) {
        if ((time$27216) !== false) {
          return set_text$21$27dom(time$27216, $B["string-append"](clock$27clock(s), " / ", clock$27clock(duration$27205)));
        } else {
          return false;
        }
      });
      on$27dom(video, timeupdate$27media, function (e) {
        (((seek$27215) !== false ? (dragging$27217 === false) : false) ? set_field$21$27dom(seek$27215, $B["number->string"]($B["exact"]($B["floor"](position$27209())))) : false);
        return show$27218(position$27209());
      });
      if ((seek$27215) !== false) {
        on$27dom(seek$27215, input$27dom, function (e) {
          (dragging$27217 = true);
          return show$27218(number_of_field$27film(seek$27215));
        });
        return on$27dom(seek$27215, change$27dom, function (e) {
          (dragging$27217 = false);
          (offset$27207 = number_of_field$27film(seek$27215));
          tracks_from$21$27tracks(video, offset$27207);
          const $c1 = $B["floor"](offset$27207);
          if (!Number.isInteger($c1)) throw $notInteger;
          set_source$21$27media(video, $B["string-append"]("/live/", file$27203, "?t=", $B["number->string"]($c1), ($B["equal?"](format$27204, "0") ? "" : $B["string-append"]("&format=", format$27204))));
          return play$21$27media(video);
        });
      } else {
        return false;
      }
    } else {
      return false;
    }
  });
  (number_of_field$27film = function (e) {
    let n$27219;
    (n$27219 = $B["string->number"](value_of$27dom(e)));
    if ((n$27219) !== false) {
      return $theReal((n$27219 + 0.0));
    } else {
      return 0.0;
    }
  });
  (targets$27where = $B["vector"]());
  (asked$27where = 0);
  (asked_href$27where = "");
  (waiting$27where = 0);
  (sent$27where = 0);
  (other_screens$27where = function () {
    let from$27221, me$27220;
    (me$27220 = $B["string-append"](browser_id$27socket(), $B["string-append"](".", tab$27socket)));
    (from$27221 = function (i) {
      for (;;) {
        if ((i < 0)) {
          return null;
        } else {
          if ($B["equal?"]($B["map-ref"]($B["vector-ref"](targets$27where, i), "id", ""), me$27220)) {
            const $t0 = (i - 1);
            i = $t0;
            continue;
          } else {
            return $B["cons"]($B["vector-ref"](targets$27where, i), from$27221((i - 1)));
          }
        }
      }
    });
    return $B["reverse"](from$27221(($B["vector-length"](targets$27where) - 1)));
  });
  (screen_of$27where = function (id) {
    let from;
    (from = function (i) {
      for (;;) {
        if ((i < 0)) {
          return false;
        } else {
          if ($B["equal?"]($B["map-ref"]($B["vector-ref"](targets$27where, i), "id", ""), id)) {
            return $B["vector-ref"](targets$27where, i);
          } else {
            const $t0 = (i - 1);
            i = $t0;
            continue;
          }
        }
      }
    });
    return from(($B["vector-length"](targets$27where) - 1));
  });
  (send_to$27where = function (t, href) {
    let msg$27i99, this$27222;
    if (((msg$27i99 = $B["map-of"]("type", "play", "target", $B["map-ref"](t, "id", ""), "href", href)), ((open_socket$27socket) !== false ? socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i99)) : false))) {
      (this$27222 = (sent$27where + 1));
      (sent$27where = this$27222);
      (waiting$27where = this$27222);
      return after$27page(5000, function () {
        if ((waiting$27where === this$27222)) {
          (waiting$27where = 0);
          return alert$21$27page($B["string-append"]($B["map-ref"](t, "name", ""), " didn't answer."));
        } else {
          return false;
        }
      });
    } else {
      return alert$21$27page("Not connected to HazelFlix just now: try again in a moment.");
    }
  });
  (ask_where$27where = function (href, there) {
    let choices;
    (choices = function (l) {
      let t$27223;
      if ($B["null?"](l)) {
        return null;
      } else {
        (t$27223 = $B["car"](l));
        return $B["cons"]($B["cons"]($B["map-ref"](t$27223, "name", ""), function () {
          return send_to$27where(t$27223, href);
        }), choices($B["cdr"](l)));
      }
    });
    return choose$27ui("Play where?", $B["cons"]($B["cons"]("This browser", function () {
      return go$21$27page(href);
    }), choices(there)));
  });
  (ask_which$27where = function (href, there) {
    let msg$27i100, n$27224;
    (n$27224 = (asked$27where + 1));
    (asked$27where = n$27224);
    (asked_href$27where = href);
    if (((msg$27i100 = $B["map-of"]("type", "can-play", "n", n$27224, "href", href)), ((open_socket$27socket) !== false ? socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i100)) : false))) {
      return after$27page(1000, function () {
        if ((asked$27where === n$27224)) {
          (asked$27where = 0);
          return ask_where$27where(href, there);
        } else {
          return false;
        }
      });
    } else {
      (asked$27where = 0);
      return ask_where$27where(href, there);
    }
  });
  (only_able$27where = function (there, ids) {
    let in$3f;
    (in$3f = function (id, i) {
      for (;;) {
        if ((i < 0)) {
          return false;
        } else {
          if ($B["equal?"]($B["vector-ref"](ids, i), id)) {
            return true;
          } else {
            const $t0 = id;
            const $t1 = (i - 1);
            id = $t0;
            i = $t1;
            continue;
          }
        }
      }
    });
    if ($B["null?"](there)) {
      return null;
    } else {
      if ((in$3f($B["map-ref"]($B["car"](there), "id", ""), ($B["vector-length"](ids) - 1))) !== false) {
        return $B["cons"]($B["car"](there), only_able$27where($B["cdr"](there), ids));
      } else {
        return only_able$27where($B["cdr"](there), ids);
      }
    }
  });
  (player_link$3f$27where = function (href) {
    let b$27225$27i101, b$27225$27i102;
    if ($B["string-prefix?"]("/play/", href)) {
      if ((6 < $B["string-length"](href))) {
        (b$27225$27i101 = $B["byte-ref"](href, 6));
        if ((b$27225$27i101 >= 48)) {
          return (b$27225$27i101 <= 57);
        } else {
          return false;
        }
      } else {
        return false;
      }
    } else {
      if ($B["string-prefix?"]("/watch/", href)) {
        if ((7 < $B["string-length"](href))) {
          (b$27225$27i102 = $B["byte-ref"](href, 7));
          if ((b$27225$27i102 >= 48)) {
            return (b$27225$27i102 <= 57);
          } else {
            return false;
          }
        } else {
          return false;
        }
      } else {
        return false;
      }
    }
  });
  (play_where$27where = function () {
    let handler$27i103, handler$27i104, handler$27i105, handler$27i106;
    ((handler$27i103 = function (text, m) {
      return (targets$27where = $theVector($B["map-ref"](m, "targets", $B["vector"]())));
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "targets", $B["append"]($B["map-ref"](handlers$27socket, "targets", null), $listFromEnd(handler$27i103)))));
    ((handler$27i104 = function (text, m) {
      if ((waiting$27where > 0)) {
        (waiting$27where = 0);
        return go$21$27page($B["string-append"]("/remote?target=", encode_component$27page($B["map-ref"](m, "target", ""))));
      } else {
        return false;
      }
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "played", $B["append"]($B["map-ref"](handlers$27socket, "played", null), $listFromEnd(handler$27i104)))));
    ((handler$27i105 = function (text, m) {
      if ((waiting$27where > 0)) {
        (waiting$27where = 0);
        return alert$21$27page($B["map-ref"](m, "why", ""));
      } else {
        return false;
      }
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "failed", $B["append"]($B["map-ref"](handlers$27socket, "failed", null), $listFromEnd(handler$27i105)))));
    ((handler$27i106 = function (text, m) {
      let able$27226, href$27227;
      if (((asked$27where > 0) ? ($B["map-ref"](m, "n", 0) === asked$27where) : false)) {
        (able$27226 = only_able$27where(other_screens$27where(), $B["map-ref"](m, "targets", $B["vector"]())));
        (href$27227 = asked_href$27where);
        (asked$27where = 0);
        if ($B["null?"](able$27226)) {
          return go$21$27page(href$27227);
        } else {
          return ask_where$27where(href$27227, able$27226);
        }
      } else {
        return false;
      }
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "can-play", $B["append"]($B["map-ref"](handlers$27socket, "can-play", null), $listFromEnd(handler$27i106)))));
    return on_document$27dom(click$27dom, function (e) {
      let a$27228, href$27229, there$27230;
      (a$27228 = closest_of$27dom(e, "a[href]"));
      if (((a$27228) !== false ? ((default_prevented$3f$27dom(e) === false) ? (plain_click$3f$27dom(e) ? (by_id$27dom("ready") === false) : false) : false) : false)) {
        (href$27229 = attribute_of$27dom(a$27228, "href"));
        (there$27230 = other_screens$27where());
        if ((player_link$3f$27where(href$27229) ? (($B["null?"](there$27230) === false) ? dialogs$3f$27dom() : false) : false)) {
          prevent_default$21$27dom(e);
          return ask_which$27where(href$27229, there$27230);
        } else {
          return false;
        }
      } else {
        return false;
      }
    });
  });
  (text$21$27ready = function (id, text) {
    let e$27231;
    (e$27231 = by_id$27dom(id));
    if ((e$27231) !== false) {
      return set_text$21$27dom(e$27231, text);
    } else {
      return false;
    }
  });
  (ready_to_play$27ready = function () {
    let ready$27232, video$27233;
    (ready$27232 = by_id$27dom("ready"));
    (video$27233 = media_by_id$27media("screen"));
    if ((((ready$27232) !== false ? video$27233 : false)) !== false) {
      return screen_plays$27ready(video$27233);
    } else {
      return false;
    }
  });
  (screen_plays$27ready = function (video) {
    let card$27237, duration$27246, film$27240, film$27i134, films$27238, handler$27i140, handler$27i147, handler$27i150, handler$27i166, item$27239, loaded$27250, on_load$27i135, on_sleep$27i137, on_wake$27i136, player$27242, reached$27241, report$27248, screen$27236, show_name$27245, start$27234, started$27244, state$27247, still$27243, stirred$27249, stop$27251, wait$27235;
    (start$27234 = by_id$27dom("ready-start"));
    (wait$27235 = by_id$27dom("ready-wait"));
    (screen$27236 = by_id$27dom("ready-screen"));
    (card$27237 = by_id$27dom("ready-card"));
    (films$27238 = $B["map-of"]());
    (item$27239 = false);
    (film$27240 = false);
    (reached$27241 = 0.0);
    (player$27242 = false);
    (still$27243 = 0);
    (started$27244 = function () {
      return player$27242;
    });
    (show_name$27245 = function () {
      let name$27252;
      (name$27252 = $B["map-ref"](self$27socket, "name", ""));
      if ($B["equal?"](name$27252, "")) {
        return false;
      } else {
        text$21$27ready("ready-hint-name", $B["string-append"]("\xe2\x80\x9c", name$27252, "\xe2\x80\x9d"));
        return text$21$27ready("ready-name", ($B["equal?"]($B["map-ref"](self$27socket, "role", ""), "play") ? $B["string-append"]("This screen is ", name$27252, ".") : $B["string-append"]("This screen is ", name$27252, ": set it to Play in Settings, Browsers, so others can send to it.")));
      }
    });
    (duration$27246 = function () {
      if ($B["map?"](film$27240)) {
        return real_of$27said($B["map-ref"](film$27240, "duration", 0));
      } else {
        if ($B["map?"](item$27239)) {
          return real_of$27said($B["map-ref"](item$27239, "duration", 0));
        } else {
          return 0.0;
        }
      }
    });
    (state$27247 = function () {
      let msg$27i113, r$27i107, x$27i108, x$27i109, x$27i110, x$27i111, x$27i112;
      (msg$27i113 = $B["map-of"]("type", "state", "playing", ($B["map?"](item$27239) ? true : false), "paused", media_paused$3f$27media(video), "position", ((x$27i108 = ((r$27i107 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 3, r$27i107))()), $B["exact"]($B["floor"](real_of$27said(x$27i108)))), "duration", ((x$27i109 = duration$27246()), $B["exact"]($B["floor"](real_of$27said(x$27i109)))), "title", ($B["map?"](item$27239) ? ((x$27i110 = $B["map-ref"](item$27239, "title", "")), ($B["string?"](x$27i110) ? x$27i110 : ($B["number?"](x$27i110) ? $B["number->string"](x$27i110) : ""))) : ""), "label", text_of$27dom(by_id$27dom("ready-label")), "poster", ($B["map?"](film$27240) ? ((x$27i111 = $B["map-ref"](film$27240, "poster", "")), ($B["string?"](x$27i111) ? x$27i111 : ($B["number?"](x$27i111) ? $B["number->string"](x$27i111) : ""))) : ($B["map?"](item$27239) ? ((x$27i112 = $B["map-ref"](item$27239, "art", "")), ($B["string?"](x$27i112) ? x$27i112 : ($B["number?"](x$27i112) ? $B["number->string"](x$27i112) : ""))) : "")), "volume", volume$27media(video), "muted", muted$3f$27media(video), "subtitles", ($B["map?"](film$27240) ? $B["map-ref"](film$27240, "subtitles", 0) : 0), "subtitlesOn", subtitles_showing$3f$27media(video), "next", ($B["map?"](film$27240) ? $B["map-ref"](film$27240, "next", 0) : 0)));
      if ((open_socket$27socket) !== false) {
        return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i113));
      } else {
        return false;
      }
    });
    (report$27248 = function () {
      let msg$27i116, x$27i114, x$27i115;
      if (($B["map?"](film$27240) ? (reached$27241 > 0.0) : false)) {
        (msg$27i116 = $B["map-of"]("type", "progress", "film", $B["map-ref"](film$27240, "film", 0), "file", $B["map-ref"](film$27240, "file", 0), "position", ((x$27i114 = reached$27241), ($B["round"]((10.0 * x$27i114)) / 10.0)), "duration", ((x$27i115 = real_of$27said($B["map-ref"](film$27240, "duration", 0))), ($B["round"]((10.0 * x$27i115)) / 10.0))));
        if ((open_socket$27socket) !== false) {
          return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i116));
        } else {
          return false;
        }
      } else {
        return false;
      }
    });
    (stirred$27249 = function () {
      remove_class$21$27dom(screen$27236, "still");
      cancel_timer$21$27page(still$27243);
      return (still$27243 = after$27page(3000, function () {
        return add_class$21$27dom(screen$27236, "still");
      }));
    });
    (loaded$27250 = function (i, p) {
      let album$27254, art$27263, artist$27253, each$27256, each$27260, labels$27258, languages$27257, or$27value$27262, shown$27259, tracks$27255, x$27i117, x$27i118, x$27i119, x$27i120, x$27i121, x$27i122, x$27i123, x$27i126, x$27i127, x$27i128, x$27i129, x$27i130;
      report$27248();
      (item$27239 = i);
      (film$27240 = p);
      (reached$27241 = 0.0);
      text$21$27ready("ready-title", ((x$27i117 = $B["map-ref"](i, "title", "")), ($B["string?"](x$27i117) ? x$27i117 : ($B["number?"](x$27i117) ? $B["number->string"](x$27i117) : ""))));
      text$21$27ready("ready-label", ($B["map?"](p) ? ((x$27i118 = $B["map-ref"](p, "label", "")), ($B["string?"](x$27i118) ? x$27i118 : ($B["number?"](x$27i118) ? $B["number->string"](x$27i118) : ""))) : ((artist$27253 = ((x$27i119 = $B["map-ref"](i, "artist", "")), ($B["string?"](x$27i119) ? x$27i119 : ($B["number?"](x$27i119) ? $B["number->string"](x$27i119) : "")))), (album$27254 = ((x$27i120 = $B["map-ref"](i, "album", "")), ($B["string?"](x$27i120) ? x$27i120 : ($B["number?"](x$27i120) ? $B["number->string"](x$27i120) : "")))), ($B["equal?"](artist$27253, "") ? album$27254 : ($B["equal?"](album$27254, "") ? artist$27253 : $B["string-append"](artist$27253, " \xc2\xb7 ", album$27254))))));
      text$21$27ready("ready-time", "");
      show_subtitles$21$27media(video, -1);
      ((tracks$27255 = query_all_in$27dom(video, "track")), ((each$27256 = function (n) {
        for (;;) {
          if ((n < $B["vector-length"](tracks$27255))) {
            remove$21$27dom($B["vector-ref"](tracks$27255, n));
            const $t0 = (n + 1);
            n = $t0;
            continue;
          } else {
            return false;
          }
        }
      }), each$27256(0)));
      ($B["map?"](p) ? ((languages$27257 = $B["string-split"](((x$27i121 = $B["map-ref"](p, "subtitle-languages", "")), ($B["string?"](x$27i121) ? x$27i121 : ($B["number?"](x$27i121) ? $B["number->string"](x$27i121) : ""))), ",")), (labels$27258 = $B["string-split"](((x$27i122 = $B["map-ref"](p, "subtitle-labels", "")), ($B["string?"](x$27i122) ? x$27i122 : ($B["number?"](x$27i122) ? $B["number->string"](x$27i122) : ""))), ",")), (shown$27259 = ((x$27i123 = $B["map-ref"](p, "subtitle-shown", -1)), $B["exact"]($B["floor"](real_of$27said(x$27i123))))), ((each$27260 = function (n, ls, bs) {
        let t$27261, x$27i124, x$27i125;
        for (;;) {
          if ((n < ((x$27i124 = $B["map-ref"](p, "subtitles", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i124)))))) {
            (t$27261 = make_element$27dom("track"));
            set_attribute$21$27dom(t$27261, "kind", "subtitles");
            (($B["pair?"](ls) ? ($B["equal?"]($B["car"](ls), "") === false) : false) ? set_attribute$21$27dom(t$27261, "srclang", $B["car"](ls)) : false);
            ($B["pair?"](bs) ? set_attribute$21$27dom(t$27261, "label", $B["car"](bs)) : false);
            set_attribute$21$27dom(t$27261, "src", $B["string-append"]("/subs/", ((x$27i125 = $B["map-ref"](p, "file", 0)), ($B["string?"](x$27i125) ? x$27i125 : ($B["number?"](x$27i125) ? $B["number->string"](x$27i125) : ""))), "/", $B["number->string"](n)));
            ((n === shown$27259) ? set_attribute$21$27dom(t$27261, "default", "") : false);
            append$21$27dom(video, t$27261);
            const $t0 = (n + 1);
            const $t1 = ($B["pair?"](ls) ? $B["cdr"](ls) : ls);
            const $t2 = ($B["pair?"](bs) ? $B["cdr"](bs) : bs);
            n = $t0;
            ls = $t1;
            bs = $t2;
            continue;
          } else {
            return false;
          }
        }
      }), each$27260(0, languages$27257, labels$27258))) : false);
      set_poster$21$27media(video, ($B["map?"](p) ? ((x$27i126 = $B["map-ref"](p, "poster", "")), ($B["string?"](x$27i126) ? x$27i126 : ($B["number?"](x$27i126) ? $B["number->string"](x$27i126) : ""))) : ""));
      set_hidden$21$27dom(card$27237, ((or$27value$27262 = $B["map?"](p)), (or$27value$27262 ? or$27value$27262 : $B["equal?"]($B["map-ref"](i, "kind", ""), "video"))));
      text$21$27ready("ready-card-title", ((x$27i127 = $B["map-ref"](i, "title", "")), ($B["string?"](x$27i127) ? x$27i127 : ($B["number?"](x$27i127) ? $B["number->string"](x$27i127) : ""))));
      text$21$27ready("ready-card-artist", ((x$27i128 = $B["map-ref"](i, "artist", "")), ($B["string?"](x$27i128) ? x$27i128 : ($B["number?"](x$27i128) ? $B["number->string"](x$27i128) : ""))));
      text$21$27ready("ready-card-album", ((x$27i129 = $B["map-ref"](i, "album", "")), ($B["string?"](x$27i129) ? x$27i129 : ($B["number?"](x$27i129) ? $B["number->string"](x$27i129) : ""))));
      ((art$27263 = ((x$27i130 = $B["map-ref"](i, "art", "")), ($B["string?"](x$27i130) ? x$27i130 : ($B["number?"](x$27i130) ? $B["number->string"](x$27i130) : "")))), set_style$21$27dom(by_id$27dom("ready-card-back"), "background-image", ($B["equal?"](art$27263, "") ? "none" : $B["string-append"]("url(\"", art$27263, "\")"))));
      stirred$27249();
      return state$27247();
    });
    (stop$27251 = function () {
      let r$27i131, r$27i132, r$27i133;
      if (((r$27i131 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 5, r$27i131))()) {
        ((r$27i132 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 2, r$27i132))("pause", null);
        return ((r$27i133 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 1, r$27i133))();
      } else {
        return false;
      }
    });
    (player$27242 = start_player$27player(screen$27236, ((film$27i134 = function (i) {
      return $B["map-ref"](films$27238, $B["map-ref"](i, "file", 0), false);
    }), (on_load$27i135 = loaded$27250), (on_wake$27i136 = function () {
      set_hidden$21$27dom(start$27234, true);
      set_hidden$21$27dom(wait$27235, true);
      set_hidden$21$27dom(screen$27236, false);
      stirred$27249();
      return false;
    }), (on_sleep$27i137 = function () {
      report$27248();
      (item$27239 = false);
      (film$27240 = false);
      set_hidden$21$27dom(screen$27236, true);
      set_hidden$21$27dom(wait$27235, (hidden$3f$27dom(start$27234) === false));
      state$27247();
      return false;
    }), $B["%record-make"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", true, false, film$27i134, on_load$27i135, on_wake$27i136, on_sleep$27i137))));
    on$27dom(by_id$27dom("ready-go"), click$27dom, function (e) {
      play$21$27media(video);
      pause$21$27media(video);
      fullscreen$21$27page();
      set_hidden$21$27dom(start$27234, true);
      set_hidden$21$27dom(wait$27235, false);
      add_class$21$27dom(body$27dom(), "ready-on");
      show_name$27245();
      return again$27intro();
    });
    on$27dom(by_id$27dom("ready-home"), click$27dom, function (e) {
      return stop$27251();
    });
    on$27dom(video, timeupdate$27media, function (e) {
      let at$27264, length$27265, r$27i138;
      (at$27264 = ((r$27i138 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 3, r$27i138))());
      (length$27265 = duration$27246());
      (($B["map?"](item$27239) ? (media_time$27media(video) > 0.0) : false) ? (reached$27241 = at$27264) : false);
      return text$21$27ready("ready-time", (($B["map?"](item$27239) ? (length$27265 > 0.0) : false) ? $B["string-append"](clock$27clock(at$27264), " / ", clock$27clock((length$27265 - at$27264))) : ""));
    });
    on$27dom(video, ended$27media, function (e) {
      let q$27266, r$27i139;
      (q$27266 = ((r$27i139 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 7, r$27i139))());
      if (((q$27266) !== false ? (($B["map-ref"](q$27266, "at", 0) >= ($B["vector-length"]($B["map-ref"](q$27266, "items", $B["vector"]())) - 1)) ? $B["equal?"]($B["map-ref"](q$27266, "repeat", ""), "off") : false) : false)) {
        report$27248();
        return after$27page(500, stop$27251);
      } else {
        return false;
      }
    });
    on$27dom(screen$27236, mousemove$27dom, function (e) {
      return stirred$27249();
    });
    on$27dom(screen$27236, pointerdown$27dom, function (e) {
      return stirred$27249();
    });
    on$27dom(screen$27236, touchstart$27dom, function (e) {
      return stirred$27249();
    });
    on_document$27dom(keydown$27dom, function (e) {
      if (hidden$3f$27dom(screen$27236)) {
        return false;
      } else {
        return stirred$27249();
      }
    });
    on$27dom(video, play$27media, function (e) {
      return state$27247();
    });
    on$27dom(video, pause$27media, function (e) {
      state$27247();
      return report$27248();
    });
    on$27dom(video, volumechange$27media, function (e) {
      return state$27247();
    });
    on$27dom(video, seeked$27media, function (e) {
      return state$27247();
    });
    every$27page(1000, function () {
      if (($B["map?"](item$27239) ? (media_paused$3f$27media(video) === false) : false)) {
        return state$27247();
      } else {
        return false;
      }
    });
    every$27page(10000, function () {
      if (($B["map?"](item$27239) ? (media_paused$3f$27media(video) === false) : false)) {
        return report$27248();
      } else {
        return false;
      }
    });
    ((handler$27i140 = function (text, m) {
      return show_name$27245();
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "you", $B["append"]($B["map-ref"](handlers$27socket, "you", null), $listFromEnd(handler$27i140)))));
    ((handler$27i147 = function (text, p) {
      let r$27i141, r$27i142, r$27i144, r$27i145, x$27i143, x$27i146;
      (films$27238 = $B["map-set"](films$27238, $B["map-ref"](p, "file", 0), p));
      if ((((r$27i141 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 5, r$27i141))() ? (((r$27i142 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 6, r$27i142))() === ((x$27i143 = $B["map-ref"](p, "queue", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i143))))) : false)) {
        return ((r$27i144 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 8, r$27i144))();
      } else {
        return ((r$27i145 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 0, r$27i145))(((x$27i146 = $B["map-ref"](p, "queue", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i146)))));
      }
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "play", $B["append"]($B["map-ref"](handlers$27socket, "play", null), $listFromEnd(handler$27i147)))));
    ((handler$27i150 = function (text, m) {
      let r$27i148, x$27i149;
      return ((r$27i148 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 0, r$27i148))(((x$27i149 = $B["map-ref"](m, "queue", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i149)))));
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "music", $B["append"]($B["map-ref"](handlers$27socket, "music", null), $listFromEnd(handler$27i150)))));
    (handler$27i166 = function (text, m) {
      let at$27269, c$27267, or$27value$27270, or$27value$27271, or$27value$27273, q$27268, r$27i151, r$27i152, r$27i153, r$27i156, r$27i157, r$27i159, r$27i161, r$27i163, r$27i164, r$27i165, v$27272, x$27i154, x$27i155, x$27i158, x$27i160, x$27i162;
      (c$27267 = $B["map-ref"](m, "command", ""));
      (q$27268 = ((r$27i151 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 7, r$27i151))());
      (at$27269 = ((r$27i152 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 3, r$27i152))());
      ($B["equal?"](c$27267, "stop") ? stop$27251() : ((((r$27i153 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 5, r$27i153))() === false) ? false : (((or$27value$27270 = $B["equal?"](c$27267, "toggle")), (or$27value$27270 ? or$27value$27270 : ((or$27value$27271 = ($B["equal?"](c$27267, "play") ? ((q$27268) !== false ? ((x$27i154 = $B["map-ref"](q$27268, "paused", false)), ((x$27i154) !== false ? (((x$27i154 === $sym("null")) === false) ? (($B["equal?"](x$27i154, 0) === false) ? ($B["equal?"](x$27i154, "") === false) : false) : false) : false)) : false) : false)), (or$27value$27271 ? or$27value$27271 : ($B["equal?"](c$27267, "pause") ? ((q$27268) !== false ? (((x$27i155 = $B["map-ref"](q$27268, "paused", false)), ((x$27i155) !== false ? (((x$27i155 === $sym("null")) === false) ? (($B["equal?"](x$27i155, 0) === false) ? ($B["equal?"](x$27i155, "") === false) : false) : false) : false)) === false) : false) : false))))) ? ((r$27i156 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 2, r$27i156))("toggle", null) : ($B["equal?"](c$27267, "back") ? ((r$27i157 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 2, r$27i157))("seek", $listFromEnd($B["cons"]("value", ((v$27272 = ((x$27i158 = (at$27269 - 10.0)), $B["exact"]($B["floor"](real_of$27said(x$27i158))))), ((v$27272 > 0) ? v$27272 : 0))))) : ($B["equal?"](c$27267, "forward") ? ((r$27i159 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 2, r$27i159))("seek", $listFromEnd($B["cons"]("value", ((x$27i160 = (at$27269 + 30.0)), $B["exact"]($B["floor"](real_of$27said(x$27i160))))))) : ($B["equal?"](c$27267, "seek") ? ((r$27i161 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 2, r$27i161))("seek", $listFromEnd($B["cons"]("value", ((x$27i162 = $B["map-ref"](m, "value", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i162))))))) : ($B["equal?"](c$27267, "next") ? ((r$27i163 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 2, r$27i163))("next", null) : ($B["equal?"](c$27267, "prev") ? ((r$27i164 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 2, r$27i164))("prev", null) : ($B["equal?"](c$27267, "volume-down") ? set_volume$21$27media(video, (volume$27media(video) - 0.10000000000000001)) : ($B["equal?"](c$27267, "volume-up") ? (set_muted$21$27media(video, false), set_volume$21$27media(video, (volume$27media(video) + 0.10000000000000001))) : ($B["equal?"](c$27267, "mute") ? set_muted$21$27media(video, (muted$3f$27media(video) === false)) : ($B["equal?"](c$27267, "subtitles") ? show_subtitles$21$27media(video, (subtitles_showing$3f$27media(video) ? -1 : 0)) : false))))))))))));
      if ((((or$27value$27273 = $B["equal?"](c$27267, "stop")), (or$27value$27273 ? or$27value$27273 : ((r$27i165 = started$27244()), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 5, r$27i165))()))) !== false) {
        return state$27247();
      } else {
        return false;
      }
    });
    return (handlers$27socket = $B["map-set"](handlers$27socket, "control", $B["append"]($B["map-ref"](handlers$27socket, "control", null), $listFromEnd(handler$27i166))));
  });
  (hide$21$27remote = function (id, hidden) {
    let e$27274;
    (e$27274 = by_id$27dom(id));
    if ((e$27274) !== false) {
      return set_hidden$21$27dom(e$27274, hidden);
    } else {
      return false;
    }
  });
  (text$21$27remote = function (id, text) {
    let e$27275;
    (e$27275 = by_id$27dom(id));
    if ((e$27275) !== false) {
      return set_text$21$27dom(e$27275, text);
    } else {
      return false;
    }
  });
  (as_queue$27remote = $B["map-of"]("toggle", "toggle", "play", "toggle", "pause", "toggle", "next", "next", "prev", "prev", "seek", "seek", "back", "seek", "forward", "seek"));
  (remote_controls$27remote = function () {
    let remote$27276;
    (remote$27276 = by_id$27dom("remote"));
    if ((remote$27276) !== false) {
      return controls$27remote(remote$27276);
    } else {
      return false;
    }
  });
  (controls$27remote = function (remote) {
    let button$27349, chosen$27277, command$27299, dragging$27278, find_playing$27291, from_queue$27288, handler$27i191, handler$27i194, handler$27i195, handler$27i196, has$3f$27292, list$27350, listed$27286, listing$27285, names$27279, names_of$27293, others$27289, picked$27280, playing$3f$27290, queue_of$27287, queue_row$27298, queue_shape$27297, queues$27282, render$27295, seek$27284, seek_value$27300, show_queue$27296, states$27281, tab$21$27294, tabs$27283;
    (chosen$27277 = data_of$27dom(remote, "target"));
    (dragging$27278 = false);
    (names$27279 = "");
    (picked$27280 = ($B["equal?"](data_of$27dom(remote, "target"), "") === false));
    (states$27281 = $B["map-of"]());
    (queues$27282 = $B["map-of"]());
    (tabs$27283 = by_id$27dom("remote-tabs"));
    (seek$27284 = by_id$27dom("remote-seek"));
    (listing$27285 = false);
    (listed$27286 = "");
    (queue_of$27287 = function (t) {
      let x$27i167;
      if (($B["map?"](t) ? (((x$27i167 = $B["map-ref"](t, "queue", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i167)))) > 0) : false)) {
        return $B["map-ref"](queues$27282, $B["map-ref"](t, "queue", 0), false);
      } else {
        return false;
      }
    });
    (from_queue$27288 = function (t) {
      let item$27302, kind$27303, or$27value$27305, paused$27304, q$27301, x$27i168, x$27i169, x$27i170, x$27i171, x$27i172, x$27i173;
      (q$27301 = queue_of$27287(t));
      if (((q$27301) !== false ? ($B["vector-length"]($B["map-ref"](q$27301, "items", $B["vector"]())) > 0) : false)) {
        (item$27302 = $B["vector-ref"]($B["map-ref"](q$27301, "items", $B["vector"]()), $B["map-ref"](q$27301, "at", 0)));
        (kind$27303 = $B["map-ref"](item$27302, "kind", ""));
        (paused$27304 = ((x$27i168 = $B["map-ref"](q$27301, "paused", false)), ((x$27i168) !== false ? (((x$27i168 === $sym("null")) === false) ? (($B["equal?"](x$27i168, 0) === false) ? ($B["equal?"](x$27i168, "") === false) : false) : false) : false)));
        if (((or$27value$27305 = $B["equal?"](kind$27303, "film")), (or$27value$27305 ? or$27value$27305 : $B["equal?"](kind$27303, "episode")))) {
          return false;
        } else {
          return $B["map-of"]("playing", true, "paused", paused$27304, "music", true, "title", ((x$27i169 = $B["map-ref"](item$27302, "title", "")), ($B["string?"](x$27i169) ? x$27i169 : ($B["number?"](x$27i169) ? $B["number->string"](x$27i169) : ""))), "label", ((x$27i170 = $B["map-ref"](item$27302, "artist", "")), ($B["string?"](x$27i170) ? x$27i170 : ($B["number?"](x$27i170) ? $B["number->string"](x$27i170) : ""))), "poster", ((x$27i171 = $B["map-ref"](item$27302, "art", "")), ($B["string?"](x$27i171) ? x$27i171 : ($B["number?"](x$27i171) ? $B["number->string"](x$27i171) : ""))), "next", 1, "subtitles", 0, "duration", ((x$27i172 = $B["map-ref"](item$27302, "duration", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i172)))), "position", ((x$27i173 = (real_of$27said($B["map-ref"](q$27301, "position", 0)) + (paused$27304 ? 0.0 : ((now_ms$27page() - real_of$27said($B["map-ref"](q$27301, "received", 0))) / 1000.0)))), $B["exact"]($B["floor"](real_of$27said(x$27i173)))), "queue", $B["map-ref"](q$27301, "id", 0));
        }
      } else {
        return false;
      }
    });
    (others$27289 = function () {
      return other_screens$27where();
    });
    (playing$3f$27290 = function (id) {
      let or$27value$27307, s$27306, x$27i174;
      (s$27306 = ((or$27value$27307 = from_queue$27288(screen_of$27where(id))), ((or$27value$27307) !== false ? or$27value$27307 : $B["map-ref"](states$27281, id, false))));
      if ((s$27306) !== false) {
        (x$27i174 = $B["map-ref"](s$27306, "playing", false));
        if ((x$27i174) !== false) {
          if (((x$27i174 === $sym("null")) === false)) {
            if (($B["equal?"](x$27i174, 0) === false)) {
              return ($B["equal?"](x$27i174, "") === false);
            } else {
              return false;
            }
          } else {
            return false;
          }
        } else {
          return false;
        }
      } else {
        return false;
      }
    });
    (find_playing$27291 = function (l) {
      for (;;) {
        if ($B["null?"](l)) {
          return false;
        } else {
          if (playing$3f$27290($B["map-ref"]($B["car"](l), "id", ""))) {
            return $B["car"](l);
          } else {
            const $t0 = $B["cdr"](l);
            l = $t0;
            continue;
          }
        }
      }
    });
    (has$3f$27292 = function (l, id) {
      for (;;) {
        if ($B["null?"](l)) {
          return false;
        } else {
          if ($B["equal?"]($B["map-ref"]($B["car"](l), "id", ""), id)) {
            return true;
          } else {
            const $t0 = $B["cdr"](l);
            const $t1 = id;
            l = $t0;
            id = $t1;
            continue;
          }
        }
      }
    });
    (names_of$27293 = function (l) {
      if ($B["null?"](l)) {
        return "";
      } else {
        return $B["string-append"]($B["map-ref"]($B["car"](l), "id", ""), "\n", $B["map-ref"]($B["car"](l), "name", ""), "\n", names_of$27293($B["cdr"](l)));
      }
    });
    (tab$21$27294 = function (t) {
      let b$27308;
      (b$27308 = make_element$27dom("button"));
      set_attribute$21$27dom(b$27308, "type", "button");
      set_attribute$21$27dom(b$27308, "role", "tab");
      set_attribute$21$27dom(b$27308, "data-screen", $B["map-ref"](t, "id", ""));
      set_text$21$27dom(b$27308, $B["map-ref"](t, "name", ""));
      return append$21$27dom(tabs$27283, b$27308);
    });
    (render$27295 = function () {
      let buttons$27314, duration$27326, each$27313, each$27315, list$27309, now$27312, or$27value$27310, or$27value$27319, or$27value$27320, or$27value$27321, or$27value$27322, or$27value$27323, or$27value$27329, playing$27311, playing$27318, position$27327, poster$27324, q$27328, s$27317, src$27325, subtitles$27330, x$27i175, x$27i176, x$27i177, x$27i178, x$27i179, x$27i180, x$27i181, x$27i182, x$27i183, x$27i184;
      (list$27309 = others$27289());
      hide$21$27remote("remote-ready", ($B["equal?"]($B["map-ref"](self$27socket, "role", ""), "play") === false));
      hide$21$27remote("remote-none", ($B["null?"](list$27309) === false));
      (((has$3f$27292(list$27309, chosen$27277)) !== false ? ((or$27value$27310 = picked$27280), (or$27value$27310 ? or$27value$27310 : playing$3f$27290(chosen$27277))) : false) ? false : ((playing$27311 = find_playing$27291(list$27309)), (chosen$27277 = $theString(((playing$27311) !== false ? $B["map-ref"](playing$27311, "id", "") : ((has$3f$27292(list$27309, chosen$27277)) !== false ? chosen$27277 : ($B["null?"](list$27309) ? "" : $B["map-ref"]($B["car"](list$27309), "id", ""))))))));
      ((now$27312 = names_of$27293(list$27309)), ($B["equal?"](now$27312, names$27279) ? false : ((names$27279 = now$27312), clear$21$27dom(tabs$27283), ((each$27313 = function (l) {
        for (;;) {
          if ($B["null?"](l)) {
            return false;
          } else {
            tab$21$27294($B["car"](l));
            const $t0 = $B["cdr"](l);
            l = $t0;
            continue;
          }
        }
      }), each$27313(list$27309)))));
      ((buttons$27314 = query_all$27dom("#remote-tabs [data-screen]")), (each$27315 = function (i) {
        let b$27316;
        for (;;) {
          if ((i < $B["vector-length"](buttons$27314))) {
            (b$27316 = $B["vector-ref"](buttons$27314, i));
            set_attribute$21$27dom(b$27316, "aria-selected", ($B["equal?"](data_of$27dom(b$27316, "screen"), chosen$27277) ? "true" : "false"));
            const $t0 = (i + 1);
            i = $t0;
            continue;
          } else {
            return false;
          }
        }
      }), each$27315(0));
      (s$27317 = ((or$27value$27319 = from_queue$27288(screen_of$27where(chosen$27277))), ((or$27value$27319) !== false ? or$27value$27319 : $B["map-ref"](states$27281, chosen$27277, false))));
      (playing$27318 = ((s$27317) !== false ? ((x$27i175 = $B["map-ref"](s$27317, "playing", false)), ((x$27i175) !== false ? (((x$27i175 === $sym("null")) === false) ? (($B["equal?"](x$27i175, 0) === false) ? ($B["equal?"](x$27i175, "") === false) : false) : false) : false)) : false));
      hide$21$27remote("remote-now", (playing$27318 === false));
      hide$21$27remote("remote-idle", ((or$27value$27320 = $B["equal?"](chosen$27277, "")), (or$27value$27320 ? or$27value$27320 : ((or$27value$27321 = playing$27318), (or$27value$27321 ? or$27value$27321 : $B["equal?"]($B["map-ref"](self$27socket, "role", ""), "play"))))));
      hide$21$27remote("remote-idle-ready", ((or$27value$27322 = $B["equal?"](chosen$27277, "")), (or$27value$27322 ? or$27value$27322 : ((or$27value$27323 = playing$27318), (or$27value$27323 ? or$27value$27323 : ($B["equal?"]($B["map-ref"](self$27socket, "role", ""), "play") === false))))));
      if (playing$27318) {
        (poster$27324 = by_id$27dom("remote-poster"));
        (src$27325 = ((x$27i176 = $B["map-ref"](s$27317, "poster", "")), ($B["string?"](x$27i176) ? x$27i176 : ($B["number?"](x$27i176) ? $B["number->string"](x$27i176) : ""))));
        (duration$27326 = ((x$27i177 = $B["map-ref"](s$27317, "duration", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i177)))));
        (position$27327 = ((x$27i178 = $B["map-ref"](s$27317, "position", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i178)))));
        (q$27328 = queue_of$27287(screen_of$27where(chosen$27277)));
        ((poster$27324) !== false ? (set_hidden$21$27dom(poster$27324, $B["equal?"](src$27325, "")), ((($B["equal?"](src$27325, "") === false) ? ($B["equal?"](attribute_of$27dom(poster$27324, "src"), src$27325) === false) : false) ? set_attribute$21$27dom(poster$27324, "src", src$27325) : false)) : false);
        text$21$27remote("remote-title", ((x$27i179 = $B["map-ref"](s$27317, "title", "")), ($B["string?"](x$27i179) ? x$27i179 : ($B["number?"](x$27i179) ? $B["number->string"](x$27i179) : ""))));
        text$21$27remote("remote-label", ((x$27i180 = $B["map-ref"](s$27317, "label", "")), ($B["string?"](x$27i180) ? x$27i180 : ($B["number?"](x$27i180) ? $B["number->string"](x$27i180) : ""))));
        (dragging$27278 ? false : (set_attribute$21$27dom(seek$27284, "max", $B["number->string"](duration$27326)), set_field$21$27dom(seek$27284, $B["number->string"](position$27327)), text$21$27remote("remote-time", $B["string-append"](clock$27clock((0.0 + position$27327)), " / ", clock$27clock((0.0 + duration$27326))))));
        hide$21$27remote("remote-play", (((x$27i181 = $B["map-ref"](s$27317, "paused", false)), ((x$27i181) !== false ? (((x$27i181 === $sym("null")) === false) ? (($B["equal?"](x$27i181, 0) === false) ? ($B["equal?"](x$27i181, "") === false) : false) : false) : false)) === false));
        hide$21$27remote("remote-pause", ((x$27i182 = $B["map-ref"](s$27317, "paused", false)), ((x$27i182) !== false ? (((x$27i182 === $sym("null")) === false) ? (($B["equal?"](x$27i182, 0) === false) ? ($B["equal?"](x$27i182, "") === false) : false) : false) : false)));
        hide$21$27remote("remote-next-slot", ((q$27328) !== false ? (((or$27value$27329 = ($B["map-ref"](q$27328, "at", 0) < ($B["vector-length"]($B["map-ref"](q$27328, "items", $B["vector"]())) - 1))), (or$27value$27329 ? or$27value$27329 : $B["equal?"]($B["map-ref"](q$27328, "repeat", ""), "all"))) === false) : (((x$27i183 = $B["map-ref"](s$27317, "next", false)), ((x$27i183) !== false ? (((x$27i183 === $sym("null")) === false) ? (($B["equal?"](x$27i183, 0) === false) ? ($B["equal?"](x$27i183, "") === false) : false) : false) : false)) === false)));
        hide$21$27remote("remote-prev-slot", (((q$27328) !== false ? ($B["vector-length"]($B["map-ref"](q$27328, "items", $B["vector"]())) > 0) : false) === false));
        ((subtitles$27330 = query_in$27dom(remote, "[data-command=subtitles]")), ((subtitles$27330) !== false ? set_hidden$21$27dom(subtitles$27330, (((x$27i184 = $B["map-ref"](s$27317, "subtitles", false)), ((x$27i184) !== false ? (((x$27i184 === $sym("null")) === false) ? (($B["equal?"](x$27i184, 0) === false) ? ($B["equal?"](x$27i184, "") === false) : false) : false) : false)) === false)) : false));
        return show_queue$27296(q$27328);
      } else {
        return false;
      }
    });
    (show_queue$27296 = function (q) {
      let at$27333, each$27335, items$27332, list$27331, shape$27334;
      (list$27331 = by_id$27dom("remote-queue"));
      if ((list$27331) !== false) {
        if (((listing$27285 ? q : false) === false)) {
          set_hidden$21$27dom(list$27331, true);
          return (listed$27286 = "");
        } else {
          (items$27332 = $B["map-ref"](q, "items", $B["vector"]()));
          (at$27333 = $B["map-ref"](q, "at", 0));
          (shape$27334 = queue_shape$27297(items$27332, at$27333));
          set_hidden$21$27dom(list$27331, false);
          if ($B["equal?"](shape$27334, listed$27286)) {
            return false;
          } else {
            (listed$27286 = shape$27334);
            clear$21$27dom(list$27331);
            (each$27335 = function (i) {
              for (;;) {
                if ((i < $B["vector-length"](items$27332))) {
                  append$21$27dom(list$27331, queue_row$27298($B["vector-ref"](items$27332, i), (i === at$27333)));
                  const $t0 = (i + 1);
                  i = $t0;
                  continue;
                } else {
                  return false;
                }
              }
            });
            return each$27335(0);
          }
        }
      } else {
        return false;
      }
    });
    (queue_shape$27297 = function (items, at) {
      let each$27336;
      (each$27336 = function (i, out) {
        let x$27i185;
        for (;;) {
          if ((i < $B["vector-length"](items))) {
            const $t0 = (i + 1);
            const $t1 = $B["string-append"](out, ";", $B["number->string"](((x$27i185 = $B["map-ref"]($B["vector-ref"](items, i), "id", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i185))))));
            i = $t0;
            out = $t1;
            continue;
          } else {
            return out;
          }
        }
      });
      return each$27336(0, $B["number->string"](at));
    });
    (queue_row$27298 = function (item, playing) {
      let artist$27339, b$27338, li$27337, x$27i186, x$27i187, x$27i188;
      (li$27337 = make_element$27dom("li"));
      (b$27338 = make_element$27dom("button"));
      set_attribute$21$27dom(b$27338, "type", "button");
      set_attribute$21$27dom(b$27338, "data-item", $B["number->string"](((x$27i186 = $B["map-ref"](item, "id", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i186))))));
      set_attribute$21$27dom(b$27338, "class", (playing ? "remote-row playing" : "remote-row"));
      set_text$21$27dom(b$27338, ((artist$27339 = ((x$27i187 = $B["map-ref"](item, "artist", "")), ($B["string?"](x$27i187) ? x$27i187 : ($B["number?"](x$27i187) ? $B["number->string"](x$27i187) : "")))), $B["string-append"](((x$27i188 = $B["map-ref"](item, "title", "")), ($B["string?"](x$27i188) ? x$27i188 : ($B["number?"](x$27i188) ? $B["number->string"](x$27i188) : ""))), ($B["equal?"](artist$27339, "") ? "" : $B["string-append"](" \xc2\xb7 ", artist$27339)))));
      append$21$27dom(li$27337, b$27338);
      return li$27337;
    });
    (command$27299 = function (name, value) {
      let msg$27i189, msg$27i190, op$27341, position$27342, q$27340;
      if ($B["equal?"](chosen$27277, "")) {
        return false;
      } else {
        (q$27340 = from_queue$27288(screen_of$27where(chosen$27277)));
        (op$27341 = $B["map-ref"](as_queue$27remote, name, false));
        if ((((q$27340) !== false ? op$27341 : false)) !== false) {
          (position$27342 = $B["map-ref"](q$27340, "position", 0));
          (msg$27i189 = $B["map-of"]("type", "queue", "op", op$27341, "queue", $B["map-ref"](q$27340, "queue", 0), "value", ($B["equal?"](name, "back") ? ((position$27342 > 10) ? (position$27342 - 10) : 0) : ($B["equal?"](name, "forward") ? (position$27342 + 30) : value))));
          if ((open_socket$27socket) !== false) {
            return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i189));
          } else {
            return false;
          }
        } else {
          (msg$27i190 = $B["map-of"]("type", "control", "target", chosen$27277, "command", name, "value", value));
          if ((open_socket$27socket) !== false) {
            return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i190));
          } else {
            return false;
          }
        }
      }
    });
    (seek_value$27300 = function () {
      let n$27343;
      (n$27343 = $B["string->number"](value_of$27dom(seek$27284)));
      if ((n$27343) !== false) {
        return n$27343;
      } else {
        return 0;
      }
    });
    ((handler$27i191 = function (text, m) {
      (queues$27282 = $B["map-set"](queues$27282, $B["map-ref"](m, "id", 0), $B["map-set"](m, "received", now_ms$27page())));
      return render$27295();
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "queue", $B["append"]($B["map-ref"](handlers$27socket, "queue", null), $listFromEnd(handler$27i191)))));
    ((handler$27i194 = function (text, m) {
      let each$27345, l$27344;
      ((l$27344 = $B["map-ref"](m, "targets", $B["vector"]())), (each$27345 = function (i) {
        let msg$27i193, q$27346, x$27i192;
        for (;;) {
          if ((i < $B["vector-length"](l$27344))) {
            (q$27346 = ((x$27i192 = $B["map-ref"]($B["vector-ref"](l$27344, i), "queue", 0)), $B["exact"]($B["floor"](real_of$27said(x$27i192)))));
            (((q$27346 > 0) ? ($B["map-ref"](queues$27282, q$27346, false) === false) : false) ? ((msg$27i193 = $B["map-of"]("type", "queue", "op", "state", "queue", q$27346)), ((open_socket$27socket) !== false ? socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i193)) : false)) : false);
            const $t0 = (i + 1);
            i = $t0;
            continue;
          } else {
            return false;
          }
        }
      }), each$27345(0));
      return render$27295();
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "targets", $B["append"]($B["map-ref"](handlers$27socket, "targets", null), $listFromEnd(handler$27i194)))));
    ((handler$27i195 = function (text, m) {
      return render$27295();
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "you", $B["append"]($B["map-ref"](handlers$27socket, "you", null), $listFromEnd(handler$27i195)))));
    ((handler$27i196 = function (text, s) {
      (states$27281 = $B["map-set"](states$27281, $B["map-ref"](s, "from", ""), s));
      return render$27295();
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "state", $B["append"]($B["map-ref"](handlers$27socket, "state", null), $listFromEnd(handler$27i196)))));
    every$27page(1000, function () {
      if ((from_queue$27288(screen_of$27where(chosen$27277))) !== false) {
        return render$27295();
      } else {
        return false;
      }
    });
    on$27dom(tabs$27283, click$27dom, function (e) {
      let b$27347;
      (b$27347 = closest_of$27dom(e, "[data-screen]"));
      if ((b$27347) !== false) {
        (chosen$27277 = data_of$27dom(b$27347, "screen"));
        (picked$27280 = true);
        return render$27295();
      } else {
        return false;
      }
    });
    on$27dom(remote, click$27dom, function (e) {
      let b$27348;
      (b$27348 = closest_of$27dom(e, "[data-command]"));
      if ((b$27348) !== false) {
        return command$27299(data_of$27dom(b$27348, "command"), 0);
      } else {
        return false;
      }
    });
    ((button$27349 = by_id$27dom("remote-list")), ((button$27349) !== false ? on$27dom(button$27349, click$27dom, function (e) {
      (listing$27285 = (listing$27285 === false));
      set_attribute$21$27dom(button$27349, "aria-expanded", (listing$27285 ? "true" : "false"));
      return render$27295();
    }) : false));
    ((list$27350 = by_id$27dom("remote-queue")), ((list$27350) !== false ? on$27dom(list$27350, click$27dom, function (e) {
      let b$27351, msg$27i197, n$27353, q$27352;
      (b$27351 = closest_of$27dom(e, "[data-item]"));
      (q$27352 = queue_of$27287(screen_of$27where(chosen$27277)));
      if ((((b$27351) !== false ? q$27352 : false)) !== false) {
        (msg$27i197 = $B["map-of"]("type", "queue", "op", "jump", "queue", $B["map-ref"](q$27352, "id", 0), "item", ((n$27353 = $B["string->number"](data_of$27dom(b$27351, "item"))), ((n$27353) !== false ? n$27353 : 0))));
        if ((open_socket$27socket) !== false) {
          return socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg$27i197));
        } else {
          return false;
        }
      } else {
        return false;
      }
    }) : false));
    on$27dom(seek$27284, input$27dom, function (e) {
      (dragging$27278 = true);
      return text$21$27remote("remote-time", $B["string-append"](clock$27clock(real_of$27said(seek_value$27300())), " / ", clock$27clock(real_of$27said($B["map-ref"]($B["map-ref"](states$27281, chosen$27277, $B["map-of"]()), "duration", 0)))));
    });
    on$27dom(seek$27284, change$27dom, function (e) {
      (dragging$27278 = false);
      return command$27299("seek", seek_value$27300());
    });
    return render$27295();
  });
  (bar_player$27bar = false);
  (bar_key$27bar = "hazelflix-bar");
  (bar_wake$21$27bar = function (queue) {
    let r$27i199, r$27i200, r$27i201;
    if ((bar_player$27bar) !== false) {
      (((((r$27i199 = bar_player$27bar), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 5, r$27i199))() ? (((r$27i200 = bar_player$27bar), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 6, r$27i200))() === queue) : false)) !== false ? false : ((r$27i201 = bar_player$27bar), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 0, r$27i201))(queue));
      return true;
    } else {
      return false;
    }
  });
  (nothing$27bar = function () {
    return false;
  });
  (players_start$27bar = function () {
    let bar$27355, close$27dom$27357, film$27i202, film$27i205, handler$27i213, on_load$27i203, on_load$27i206, on_sleep$27i208, on_wake$27i207, player$27356, screen$27354;
    (screen$27354 = by_id$27dom("player-screen"));
    (bar$27355 = by_id$27dom("music-bar"));
    if ((screen$27354) !== false) {
      return start_player$27player(screen$27354, ((film$27i202 = function (item) {
        return false;
      }), (on_load$27i203 = function (item, p) {
        return false;
      }), $B["%record-make"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", false, false, film$27i202, on_load$27i203, nothing$27bar, nothing$27bar)));
    } else {
      if ((bar$27355) !== false) {
        (player$27356 = start_player$27player(bar$27355, ((film$27i205 = function (item) {
          return false;
        }), (on_load$27i206 = function (item, p) {
          return false;
        }), (on_wake$27i207 = function () {
          let r$27i204;
          set_hidden$21$27dom(bar$27355, false);
          add_class$21$27dom(body$27dom(), "with-bar");
          ((bar_player$27bar) !== false ? session_set$21$27page(bar_key$27bar, $B["number->string"](((r$27i204 = bar_player$27bar), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 6, r$27i204))())) : false);
          return false;
        }), (on_sleep$27i208 = function () {
          set_hidden$21$27dom(bar$27355, true);
          remove_class$21$27dom(body$27dom(), "with-bar");
          session_remove$21$27page(bar_key$27bar);
          return false;
        }), $B["%record-make"]("a3790718d7b36d9f|player-options|asleep bar film on-load on-wake on-sleep|", true, true, film$27i205, on_load$27i206, on_wake$27i207, on_sleep$27i208))));
        (bar_player$27bar = player$27356);
        ((close$27dom$27357 = query_in$27dom(bar$27355, "[data-bar-close]")), ((close$27dom$27357) !== false ? on$27dom(close$27dom$27357, click$27dom, function (e) {
          let r$27i209;
          return ((r$27i209 = player$27356), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 1, r$27i209))();
        }) : false));
        (handler$27i213 = function (text, m) {
          let r$27i211, r$27i212, was$27358, x$27i210;
          (was$27358 = ((x$27i210 = $B["string->number"](session_get$27page(bar_key$27bar))), $B["exact"]($B["floor"](real_of$27said(x$27i210)))));
          if ((((was$27358 > 0) ? (((r$27i211 = player$27356), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 5, r$27i211))() === false) : false)) !== false) {
            return ((r$27i212 = player$27356), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 0, r$27i212))(was$27358);
          } else {
            return false;
          }
        });
        return (handlers$27socket = $B["map-set"](handlers$27socket, "you", $B["append"]($B["map-ref"](handlers$27socket, "you", null), $listFromEnd(handler$27i213))));
      } else {
        return false;
      }
    }
  });
  (digits$3f$27bar = function (s, from) {
    let loop$27359;
    if ((from < $B["string-length"](s))) {
      (loop$27359 = function (i) {
        let b$27360;
        for (;;) {
          if ((i === $B["string-length"](s))) {
            return true;
          } else {
            if (((b$27360 = $B["byte-ref"](s, i)), ((b$27360 >= 48) ? (b$27360 <= 57) : false))) {
              const $t0 = (i + 1);
              i = $t0;
              continue;
            } else {
              return false;
            }
          }
        }
      });
      return loop$27359(from);
    } else {
      return false;
    }
  });
  (site_path$27bar = function (url) {
    let cut$27362, origin$27page$27361;
    (origin$27page$27361 = origin$27page());
    if (($B["string-prefix?"](origin$27page$27361, url) ? $B["string-prefix?"]("/", $B["substring"](url, $B["string-length"](origin$27page$27361), $B["string-length"](url))) : false)) {
      (cut$27362 = function (p, i) {
        let or$27value$27363;
        for (;;) {
          if ((i === $B["string-length"](p))) {
            if (((i > 1) ? $B["string-suffix?"]("/", p) : false)) {
              return $B["substring"](p, 0, (i - 1));
            } else {
              return p;
            }
          } else {
            if (((or$27value$27363 = ($B["byte-ref"](p, i) === 63)), (or$27value$27363 ? or$27value$27363 : ($B["byte-ref"](p, i) === 35)))) {
              const $t0 = $B["substring"](p, 0, i);
              const $t1 = 0;
              p = $t0;
              i = $t1;
              continue;
            } else {
              const $t0 = p;
              const $t1 = (i + 1);
              p = $t0;
              i = $t1;
              continue;
            }
          }
        }
      });
      return cut$27362($B["substring"](url, $B["string-length"](origin$27page$27361), $B["string-length"](url)), 0);
    } else {
      return false;
    }
  });
  (swappable$3f$27bar = function (url) {
    let or$27value$27365, or$27value$27366, or$27value$27367, or$27value$27368, or$27value$27369, or$27value$27370, or$27value$27371, p$27364;
    (p$27364 = site_path$27bar(url));
    if ((p$27364) !== false) {
      (or$27value$27365 = $B["equal?"](p$27364, "/music"));
      if (or$27value$27365) {
        return or$27value$27365;
      } else {
        (or$27value$27366 = $B["equal?"](p$27364, "/music/songs"));
        if (or$27value$27366) {
          return or$27value$27366;
        } else {
          (or$27value$27367 = $B["equal?"](p$27364, "/music/videos"));
          if (or$27value$27367) {
            return or$27value$27367;
          } else {
            (or$27value$27368 = $B["equal?"](p$27364, "/music/artists"));
            if (or$27value$27368) {
              return or$27value$27368;
            } else {
              (or$27value$27369 = $B["equal?"](p$27364, "/music/playlists"));
              if (or$27value$27369) {
                return or$27value$27369;
              } else {
                (or$27value$27370 = ($B["string-prefix?"]("/album/", p$27364) ? digits$3f$27bar(p$27364, 7) : false));
                if ((or$27value$27370) !== false) {
                  return or$27value$27370;
                } else {
                  (or$27value$27371 = ($B["string-prefix?"]("/artist/", p$27364) ? digits$3f$27bar(p$27364, 8) : false));
                  if ((or$27value$27371) !== false) {
                    return or$27value$27371;
                  } else {
                    if ($B["string-prefix?"]("/playlist/", p$27364)) {
                      return digits$3f$27bar(p$27364, 10);
                    } else {
                      return false;
                    }
                  }
                }
              }
            }
          }
        }
      }
    } else {
      return false;
    }
  });
  (kept$3f$27bar = function (e) {
    let or$27value$27372, or$27value$27373;
    (or$27value$27372 = $B["equal?"](id_of$27dom(e), "music-bar"));
    if (or$27value$27372) {
      return or$27value$27372;
    } else {
      (or$27value$27373 = $B["equal?"](tag_of$27dom(e), "SCRIPT"));
      if (or$27value$27373) {
        return or$27value$27373;
      } else {
        return $B["equal?"](id_of$27dom(e), "intro");
      }
    }
  });
  (go$27bar = function (url, push) {
    return fetch_text$27fetch(url, function (status, text) {
      let bar$27378, coming$27383, doc$27374, each$27382, each$27384, fresh$27376, fresh_body$27375, here$27377, new_style$27380, now$27381, old_style$27379;
      if ((status === 0)) {
        return go$21$27page(url);
      } else {
        (doc$27374 = read_page$27page(text));
        (fresh_body$27375 = body_of$27dom(doc$27374));
        (fresh$27376 = ((fresh_body$27375) !== false ? first_element_of$27dom(fresh_body$27375) : false));
        (here$27377 = first_element_of$27dom(body$27dom()));
        (bar$27378 = by_id$27dom("music-bar"));
        if ((((fresh$27376) !== false ? ((here$27377) !== false ? ((bar$27378) !== false ? query_in$27dom(doc$27374, "main") : false) : false) : false)) !== false) {
          (old_style$27379 = head_style$27page(this_page$27dom()));
          (new_style$27380 = head_style$27page(doc$27374));
          ((((old_style$27379) !== false ? new_style$27380 : false)) !== false ? set_text$21$27dom(old_style$27379, text_of$27dom(new_style$27380)) : false);
          set_page_title$21$27page(page_title$27page(doc$27374));
          ((now$27381 = children_of$27dom(here$27377)), ((each$27382 = function (i) {
            for (;;) {
              if ((i < $B["vector-length"](now$27381))) {
                (kept$3f$27bar($B["vector-ref"](now$27381, i)) ? false : remove$21$27dom($B["vector-ref"](now$27381, i)));
                const $t0 = (i + 1);
                i = $t0;
                continue;
              } else {
                return false;
              }
            }
          }), each$27382(0)));
          ((coming$27383 = children_of$27dom(fresh$27376)), ((each$27384 = function (i) {
            for (;;) {
              if ((i < $B["vector-length"](coming$27383))) {
                (kept$3f$27bar($B["vector-ref"](coming$27383, i)) ? false : insert_before$21$27dom(here$27377, import$21$27dom($B["vector-ref"](coming$27383, i)), bar$27378));
                const $t0 = (i + 1);
                i = $t0;
                continue;
              } else {
                return false;
              }
            }
          }), each$27384(0)));
          (push ? push_address$21$27page(url) : false);
          return scroll_to_top$21$27page();
        } else {
          return go$21$27page(url);
        }
      }
    });
  });
  (pages_swap$27bar = function () {
    if ((by_id$27dom("music-bar")) !== false) {
      on_document$27dom(click$27dom, function (e) {
        let a$27385, r$27i198$27i214, url$27386;
        if (((((bar_player$27bar) !== false ? ((r$27i198$27i214 = bar_player$27bar), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 5, r$27i198$27i214))() : false)) !== false ? ((default_prevented$3f$27dom(e) === false) ? plain_click$3f$27dom(e) : false) : false)) {
          (a$27385 = closest_of$27dom(e, "a[href]"));
          if ((a$27385) !== false) {
            (url$27386 = link_address$27page(a$27385));
            if (((($B["equal?"](url$27386, "") === false) ? swappable$3f$27bar(url$27386) : false)) !== false) {
              prevent_default$21$27dom(e);
              return go$27bar(url$27386, true);
            } else {
              return false;
            }
          } else {
            return false;
          }
        } else {
          return false;
        }
      });
      return on_window$27page(popstate$27page, function (e) {
        let r$27i198$27i215;
        if ((((((bar_player$27bar) !== false ? ((r$27i198$27i215 = bar_player$27bar), $B["%record-ref"]("43a613ede2ac6af5|player|wake sleep send position current playing? queue state reload media|", 5, r$27i198$27i215))() : false)) !== false ? swappable$3f$27bar(address$27page()) : false)) !== false) {
          return go$27bar(address$27page(), false);
        } else {
          return reload$21$27page();
        }
      });
    } else {
      return false;
    }
  });
  (send$27music = function (msg) {
    if (((open_socket$27socket) !== false ? socket_send$21$27browser$2fsocket(open_socket$27socket, $B["json-write"](msg)) : false)) {
      return false;
    } else {
      return note$27ui("Not connected to HazelFlix just now: try again in a moment.");
    }
  });
  (ask_where$27music = function (msg, there) {
    let choices;
    (choices = function (l) {
      let t$27388;
      if ($B["null?"](l)) {
        return null;
      } else {
        (t$27388 = $B["car"](l));
        return $B["cons"]($B["cons"]($B["map-ref"](t$27388, "name", ""), function () {
          return send$27music($B["map-set"](msg, "target", $B["map-ref"](t$27388, "id", "")));
        }), choices($B["cdr"](l)));
      }
    });
    return choose$27ui("Play where?", $B["cons"]($B["cons"]("This browser", function () {
      return send$27music(msg);
    }), choices(there)));
  });
  (music_buttons$27music = function () {
    let handler$27i220, handler$27i221;
    on_document$27dom(click$27dom, function (e) {
      let b$27389, msg$27390, n$27387$27i217, n$27387$27i219, s$27i216, s$27i218, there$27391;
      (b$27389 = closest_of$27dom(e, "[data-music]"));
      if ((b$27389) !== false) {
        (msg$27390 = $B["map-of"]("type", "queue", "op", data_of$27dom(b$27389, "music"), "what", data_of$27dom(b$27389, "what"), "id", ((s$27i216 = data_of$27dom(b$27389, "id")), ((n$27387$27i217 = $B["string->number"](s$27i216)), ((n$27387$27i217) !== false ? n$27387$27i217 : 0))), "start", ((s$27i218 = data_of$27dom(b$27389, "start")), ((n$27387$27i219 = $B["string->number"](s$27i218)), ((n$27387$27i219) !== false ? n$27387$27i219 : 0))), "shuffle", $B["equal?"](data_of$27dom(b$27389, "shuffle"), "1"), "next", $B["equal?"](data_of$27dom(b$27389, "next"), "1"), "queue", queue_now$27player));
        (there$27391 = other_screens$27where());
        prevent_default$21$27dom(e);
        if (($B["equal?"](data_of$27dom(b$27389, "music"), "play") ? (($B["null?"](there$27391) === false) ? (dialogs$3f$27dom() ? (by_id$27dom("player-screen") === false) : false) : false) : false)) {
          return ask_where$27music(msg$27390, there$27391);
        } else {
          return send$27music(msg$27390);
        }
      } else {
        return false;
      }
    });
    ((handler$27i220 = function (text, m) {
      let name$27392;
      if ((by_id$27dom("player-screen")) !== false) {
        return false;
      } else {
        if (($B["map-ref"](m, "elsewhere", false)) !== false) {
          return note$27ui(((name$27392 = $B["map-ref"](m, "name", "")), ($B["equal?"](name$27392, "") ? "Playing on the player that's open." : $B["string-append"]("Playing on ", name$27392, "."))));
        } else {
          if (bar_wake$21$27bar($B["map-ref"](m, "queue", 0))) {
            return false;
          } else {
            return go$21$27page($B["string-append"]("/music/player?queue=", $B["number->string"]($B["map-ref"](m, "queue", 0))));
          }
        }
      }
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "queued", $B["append"]($B["map-ref"](handlers$27socket, "queued", null), $listFromEnd(handler$27i220)))));
    (handler$27i221 = function (text, m) {
      let n$27393;
      (n$27393 = $B["map-ref"](m, "n", 1));
      return note$27ui(((n$27393 === 1) ? "Added to the queue." : $B["string-append"]($B["number->string"](n$27393), " added to the queue.")));
    });
    return (handlers$27socket = $B["map-set"](handlers$27socket, "added", $B["append"]($B["map-ref"](handlers$27socket, "added", null), $listFromEnd(handler$27i221))));
  });
  (piece$27photos = 67108864);
  (at_once$27photos = 2);
  (quiet_ms$27photos = 30000);
  (tries$27photos = 3);
  (each_of$27photos = function (l, f) {
    for (;;) {
      if ($B["null?"](l)) {
        return true;
      } else {
        f($B["car"](l));
        const $t0 = $B["cdr"](l);
        const $t1 = f;
        l = $t0;
        f = $t1;
        continue;
      }
    }
  });
  (photos_page$27photos = function () {
    let chooser$27397, finished$27405, going$27400, handler$27i235, line_for$27402, lines$27398, made$27401, next$27404, queue$27399, send_file$27406, sending$3f$27403, watch$27407;
    (chooser$27397 = by_id$27dom("photo-files"));
    (lines$27398 = by_id$27dom("photo-uploads"));
    (queue$27399 = null);
    (going$27400 = 0);
    (made$27401 = 0);
    (line_for$27402 = function (name) {
      let l$27408;
      (l$27408 = make_element$27dom("div"));
      set_text$21$27dom(l$27408, $B["string-append"](name, ": waiting"));
      append$21$27dom(lines$27398, l$27408);
      return l$27408;
    });
    (sending$3f$27403 = function () {
      let or$27value$27409;
      (or$27value$27409 = (going$27400 > 0));
      if (or$27value$27409) {
        return or$27value$27409;
      } else {
        return $B["pair?"](queue$27399);
      }
    });
    (next$27404 = function () {
      let f$27410;
      for (;;) {
        if (((going$27400 < at_once$27photos) ? $B["pair?"](queue$27399) : false)) {
          (f$27410 = $B["car"](queue$27399));
          (queue$27399 = $theList($B["cdr"](queue$27399)));
          (going$27400 = (going$27400 + 1));
          send_file$27406(f$27410);
          continue;
        } else {
          return false;
        }
      }
    });
    (finished$27405 = function () {
      (going$27400 = (going$27400 - 1));
      return next$27404();
    });
    (send_file$27406 = function (f) {
      let began$27415, failed$27416, from$27417, id$27413, line$27414, name$27411, size$27412;
      (name$27411 = file_name$27fetch(f));
      (size$27412 = file_size$27fetch(f));
      (id$27413 = $B["random-hex"](16));
      (line$27414 = line_for$27402(name$27411));
      (began$27415 = now_ms$27page());
      (failed$27416 = function (why) {
        set_text$21$27dom(line$27414, $B["string-append"](name$27411, ": ", why));
        set_style$21$27dom(line$27414, "color", "#f0b446");
        return finished$27405();
      });
      (from$27417 = function (at, tried) {
        let asked$27419, end$27418, id$27i222, most$27420, name$27i223, size$27i224;
        (end$27418 = (((at + piece$27photos) > size$27412) ? size$27412 : (at + piece$27photos)));
        (asked$27419 = now_ms$27page());
        (most$27420 = 0);
        return post_piece_watched$21$27fetch(((id$27i222 = id$27413), (name$27i223 = name$27411), (size$27i224 = size$27412), $B["string-append"]("/photos/upload?id=", id$27i222, "&name=", encode_component$27page(name$27i223), "&size=", $B["number->string"](size$27i224))), f, at, end$27418, quiet_ms$27photos, function (sent) {
          let bytes$27i225, mb$27396$27i227, ms$27i226;
          ((sent > most$27420) ? (most$27420 = sent) : false);
          return set_text$21$27dom(line$27414, $B["string-append"](name$27411, ": ", $B["number->string"]($B["quotient"]((100 * (at + sent)), size$27412)), "%", ((bytes$27i225 = (at + sent)), (ms$27i226 = (now_ms$27page() - began$27415)), ((ms$27i226 < 500.0) ? "" : ((mb$27396$27i227 = (((bytes$27i225 + 0.0) / 1048576.0) / (ms$27i226 / 1000.0))), $B["string-append"](", ", $realText(($B["round"]((mb$27396$27i227 * 10.0)) / 10.0)), " MB/s"))))));
        }, function (status, body$27dom) {
          let bytes$27i232, m$27394$27i228, m$27394$27i230, mb$27396$27i234, ms$27i233, v$27395$27i229, v$27395$27i231, why$27421;
          post_form$21$27fetch("/photos/log", $B["string-append"]("line=", encode_component$27page($B["string-append"]("page ", $B["substring"](id$27413, 0, 6), " at ", $B["number->string"](at), "-", $B["number->string"](end$27418), " try ", $B["number->string"](tried), ": status ", $B["number->string"](status), " after ", $B["number->string"]($B["exact"]($B["round"]((now_ms$27page() - asked$27419)))), " ms, ", $B["number->string"](most$27420), " bytes seen going, ", (($B["string-length"](body$27dom) > 60) ? $B["substring"](body$27dom, 0, 60) : body$27dom)))));
          if ((((status <= 0) ? (tried < tries$27photos) : false)) !== false) {
            set_text$21$27dom(line$27414, $B["string-append"](name$27411, ": ", ((status === -1) ? $B["string-append"]("the phone wouldn't hand it over (", body$27dom, "), trying again") : "stalled, trying again")));
            return after$27page(2000, function () {
              return from$27417(at, (tried + 1));
            });
          } else {
            if ((status === -1)) {
              return failed$27416($B["string-append"]("the phone wouldn't hand it over (", body$27dom, ")"));
            } else {
              if (((status === 200) === false)) {
                return failed$27416(((why$27421 = ((m$27394$27i228 = $B["json-read"](body$27dom, false)), ($B["map?"](m$27394$27i228) ? ((v$27395$27i229 = $B["map-ref"](m$27394$27i228, "error", "")), ($B["string?"](v$27395$27i229) ? v$27395$27i229 : "")) : ""))), ($B["equal?"](why$27421, "") ? "couldn't be sent" : why$27421)));
              } else {
                if ((end$27418 < size$27412)) {
                  return from$27417(end$27418, 1);
                } else {
                  if ($B["equal?"](((m$27394$27i230 = $B["json-read"](body$27dom, false)), ($B["map?"](m$27394$27i230) ? ((v$27395$27i231 = $B["map-ref"](m$27394$27i230, "state", "")), ($B["string?"](v$27395$27i231) ? v$27395$27i231 : "")) : "")), "known")) {
                    set_text$21$27dom(line$27414, $B["string-append"](name$27411, ": already here"));
                    return finished$27405();
                  } else {
                    (made$27401 = (made$27401 + 1));
                    set_text$21$27dom(line$27414, $B["string-append"](name$27411, ": sent", ((bytes$27i232 = size$27412), (ms$27i233 = (now_ms$27page() - began$27415)), ((ms$27i233 < 500.0) ? "" : ((mb$27396$27i234 = (((bytes$27i232 + 0.0) / 1048576.0) / (ms$27i233 / 1000.0))), $B["string-append"](", ", $realText(($B["round"]((mb$27396$27i234 * 10.0)) / 10.0)), " MB/s")))), ", being made ready"));
                    return finished$27405();
                  }
                }
              }
            }
          }
        });
      });
      if ((size$27412 === 0)) {
        return failed$27416("empty");
      } else {
        if ((size$27412 > piece$27photos)) {
          return failed$27416("too large: 64 MB at most");
        } else {
          return from$27417(0, 1);
        }
      }
    });
    if ((chooser$27397 === false)) {
      return false;
    } else {
      (watch$27407 = function (input$27dom) {
        return on$27dom(input$27dom, change$27dom, function (e) {
          (queue$27399 = $B["append"](queue$27399, $B["vector->list"](chosen_files$27fetch(input$27dom))));
          watch$27407(file_input_again$21$27fetch(input$27dom));
          return next$27404();
        });
      });
      watch$27407(chooser$27397);
      ((handler$27i235 = function (text, msg) {
        let or$27value$27422;
        if (((((or$27value$27422 = (made$27401 > 0)), (or$27value$27422 ? or$27value$27422 : query$27dom("[data-photos-making]")))) !== false ? (sending$3f$27403() === false) : false)) {
          return reload$21$27page();
        } else {
          return false;
        }
      }), (handlers$27socket = $B["map-set"](handlers$27socket, "photos", $B["append"]($B["map-ref"](handlers$27socket, "photos", null), $listFromEnd(handler$27i235)))));
      return photo_dialog$27photos();
    }
  });
  (place_pin$27photos = function (place) {
    let pin$27423;
    (pin$27423 = by_id$27dom("photo-dialog-place"));
    if ((pin$27423) !== false) {
      set_attribute$21$27dom(pin$27423, "data-place", place);
      return set_hidden$21$27dom(pin$27423, $B["equal?"](place, ""));
    } else {
      return false;
    }
  });
  (photo_dialog$27photos = function () {
    let cancel$27427, d$27424, delete$27428, pin$27426;
    (d$27424 = by_id$27dom("photo-dialog"));
    if (((d$27424) !== false ? dialogs$3f$27dom() : false)) {
      each_of$27photos($B["vector->list"](query_all$27dom("[data-photo]")), function (card) {
        return on$27dom(card, click$27dom, function (e) {
          let id$27425;
          if (plain_click$3f$27dom(e)) {
            (id$27425 = data_of$27dom(card, "photo"));
            prevent_default$21$27dom(e);
            set_attribute$21$27dom(by_id$27dom("photo-dialog-img"), "src", $B["string-append"]("/photo/", id$27425));
            set_text$21$27dom(by_id$27dom("photo-dialog-date"), data_of$27dom(card, "date"));
            set_field$21$27dom(by_id$27dom("photo-dialog-caption"), data_of$27dom(card, "caption"));
            place_pin$27photos(data_of$27dom(card, "place"));
            set_attribute$21$27dom(by_id$27dom("photo-dialog-form"), "action", $B["string-append"]("/photos/", id$27425));
            return show_modal$21$27dom(d$27424);
          } else {
            return false;
          }
        });
      });
      ((pin$27426 = by_id$27dom("photo-dialog-place")), ((pin$27426) !== false ? (place_pin$27photos(data_of$27dom(pin$27426, "place")), on$27dom(pin$27426, click$27dom, function (e) {
        set_field$21$27dom(by_id$27dom("photo-dialog-caption"), data_of$27dom(pin$27426, "place"));
        return focus$21$27dom(by_id$27dom("photo-dialog-caption"));
      })) : false));
      ((cancel$27427 = query$27dom("[data-photo-cancel]")), (delete$27428 = query$27dom("[data-photo-delete]")), ((cancel$27427) !== false ? on$27dom(cancel$27427, click$27dom, function (e) {
        prevent_default$21$27dom(e);
        return close_dialog$21$27dom(d$27424);
      }) : false), ((delete$27428) !== false ? on$27dom(delete$27428, click$27dom, function (e) {
        if (confirmed$3f$27page("Delete this photo? Its original goes too.")) {
          return false;
        } else {
          return prevent_default$21$27dom(e);
        }
      }) : false));
      return on$27dom(d$27424, click$27dom, function (e) {
        if ((closest_of$27dom(e, "#photo-dialog img, #photo-dialog form")) !== false) {
          return false;
        } else {
          return close_dialog$21$27dom(d$27424);
        }
      });
    } else {
      return false;
    }
  });
  (shown_ms$27saver = 10000);
  (nth$27saver = function (l, i) {
    for (;;) {
      if ((i === 0)) {
        return $B["car"](l);
      } else {
        const $t0 = $B["cdr"](l);
        const $t1 = (i - 1);
        l = $t0;
        i = $t1;
        continue;
      }
    }
  });
  (without$27saver = function (l, i) {
    if ((i === 0)) {
      return $theList($B["cdr"](l));
    } else {
      return $B["cons"]($B["car"](l), without$27saver($theList($B["cdr"](l)), (i - 1)));
    }
  });
  (saver_runs$27saver = function () {
    let saver$27429, wait$27430;
    (saver$27429 = by_id$27dom("saver"));
    (wait$27430 = by_id$27dom("ready-wait"));
    if ((((saver$27429) !== false ? wait$27430 : false)) !== false) {
      return saver_shows$27saver(saver$27429, wait$27430);
    } else {
      return false;
    }
  });
  (saver_shows$27saver = function (saver, wait) {
    let end$27440, front$27433, handler$27i242, handler$27i243, load_photos$27441, next_photo$27436, order$27432, photos$27431, show$27438, showing$27435, start$27439, texts$27437, timer$27434;
    (photos$27431 = $B["vector"]());
    (order$27432 = null);
    (front$27433 = false);
    (timer$27434 = 0);
    (showing$27435 = false);
    (next_photo$27436 = function () {
      let i$27442, p$27443;
      ($B["null?"](order$27432) ? (order$27432 = $B["vector->list"](photos$27431)) : false);
      (i$27442 = $B["exact"]($B["floor"]((random$27page() * $B["length"](order$27432)))));
      (p$27443 = nth$27saver(order$27432, i$27442));
      (order$27432 = without$27saver(order$27432, i$27442));
      return p$27443;
    });
    (texts$27437 = function (p) {
      set_text$21$27dom(by_id$27dom("saver-caption"), $B["map-ref"](p, "caption", ""));
      return set_text$21$27dom(by_id$27dom("saver-date"), $B["map-ref"](p, "date", ""));
    });
    (show$27438 = function (p) {
      let back$27447, begin_moving$27452, coming$27444, from$27450, going$27445, img$27446, scale$27i236, scale$27i239, to$27451, url$27448, x$27i237, x$27i240, y$27i238, y$27i241, zoom_in$27449;
      (coming$27444 = by_id$27dom(($B["equal?"](front$27433, "saver-a") ? "saver-b" : "saver-a")));
      (going$27445 = ((front$27433) !== false ? by_id$27dom(front$27433) : false));
      (img$27446 = query_in$27dom(coming$27444, "img"));
      (back$27447 = query_in$27dom(coming$27444, ".saver-back"));
      (url$27448 = $B["string-append"]("/photo/", $B["number->string"]($B["map-ref"](p, "id", 0))));
      (zoom_in$27449 = (random$27page() < 0.5));
      (from$27450 = ((scale$27i236 = (zoom_in$27449 ? 1.0 : 1.1000000000000001)), (x$27i237 = (-2.0 + ((2.0 - -2.0) * random$27page()))), (y$27i238 = (-2.0 + ((2.0 - -2.0) * random$27page()))), $B["string-append"]("scale(", $realText(scale$27i236), ") translate(", $B["string-append"]($realText(($B["round"]((x$27i237 * 100.0)) / 100.0)), "%"), ", ", $B["string-append"]($realText(($B["round"]((y$27i238 * 100.0)) / 100.0)), "%"), ")")));
      (to$27451 = ((scale$27i239 = (zoom_in$27449 ? 1.1000000000000001 : 1.0)), (x$27i240 = (-2.0 + ((2.0 - -2.0) * random$27page()))), (y$27i241 = (-2.0 + ((2.0 - -2.0) * random$27page()))), $B["string-append"]("scale(", $realText(scale$27i239), ") translate(", $B["string-append"]($realText(($B["round"]((x$27i240 * 100.0)) / 100.0)), "%"), ", ", $B["string-append"]($realText(($B["round"]((y$27i241 * 100.0)) / 100.0)), "%"), ")")));
      (begin_moving$27452 = function () {
        set_style$21$27dom(coming$27444, "transition", "none");
        set_style$21$27dom(coming$27444, "transform", from$27450);
        set_style$21$27dom(coming$27444, "opacity", "0");
        after$27page(50, function () {
          set_style$21$27dom(coming$27444, "transition", "transform 11.5s linear, opacity 1.5s ease");
          set_style$21$27dom(coming$27444, "transform", to$27451);
          set_style$21$27dom(coming$27444, "opacity", "1");
          texts$27437(p);
          if ((going$27445) !== false) {
            return set_style$21$27dom(going$27445, "opacity", "0");
          } else {
            return false;
          }
        });
        (front$27433 = id_of$27dom(coming$27444));
        return (timer$27434 = after$27page(shown_ms$27saver, function () {
          if (showing$27435) {
            return show$27438(next_photo$27436());
          } else {
            return false;
          }
        }));
      });
      on_once$27dom(img$27446, load$27dom, function (e) {
        if (showing$27435) {
          return begin_moving$27452();
        } else {
          return false;
        }
      });
      set_style$21$27dom(back$27447, "background-image", $B["string-append"]("url(", url$27448, ")"));
      return set_attribute$21$27dom(img$27446, "src", url$27448);
    });
    (start$27439 = function () {
      (showing$27435 = true);
      set_text$21$27dom(by_id$27dom("saver-name"), $B["map-ref"](self$27socket, "name", ""));
      set_hidden$21$27dom(saver, false);
      return show$27438(next_photo$27436());
    });
    (end$27440 = function () {
      (showing$27435 = false);
      cancel_timer$21$27page(timer$27434);
      return set_hidden$21$27dom(saver, true);
    });
    (load_photos$27441 = function () {
      return fetch_text$27fetch("/photos.json", function (status, body$27dom) {
        let l$27453;
        (l$27453 = ((status === 200) ? $B["json-read"](body$27dom, false) : false));
        if ($B["vector?"](l$27453)) {
          (photos$27431 = $theVector(l$27453));
          (order$27432 = null);
          if ((showing$27435 ? ($B["vector-length"](l$27453) === 0) : false)) {
            return end$27440();
          } else {
            return false;
          }
        } else {
          return false;
        }
      });
    });
    load_photos$27441();
    ((handler$27i242 = function (text, m) {
      return load_photos$27441();
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "photos", $B["append"]($B["map-ref"](handlers$27socket, "photos", null), $listFromEnd(handler$27i242)))));
    ((handler$27i243 = function (text, m) {
      return set_text$21$27dom(by_id$27dom("saver-name"), $B["map-ref"](self$27socket, "name", ""));
    }), (handlers$27socket = $B["map-set"](handlers$27socket, "you", $B["append"]($B["map-ref"](handlers$27socket, "you", null), $listFromEnd(handler$27i243)))));
    return every$27page(1000, function () {
      let want$27454;
      (want$27454 = ((hidden$3f$27dom(wait) === false) ? ($B["vector-length"](photos$27431) > 0) : false));
      if ((want$27454 ? (showing$27435 === false) : false)) {
        return start$27439();
      } else {
        if ((showing$27435 ? (want$27454 === false) : false)) {
          return end$27440();
        } else {
          return false;
        }
      }
    });
  });
  (full$3f$27keypad = function (field, pad) {
    let n$27455;
    (n$27455 = $B["string->number"](data_of$27dom(pad, "length")));
    if ((n$27455) !== false) {
      if ((n$27455 > 0)) {
        return ($B["string-length"](value_of$27dom(field)) >= n$27455);
      } else {
        return false;
      }
    } else {
      return false;
    }
  });
  (keypads_work$27keypad = function () {
    let field$27457, pad$27456;
    (pad$27456 = query$27dom("[data-keypad]"));
    (field$27457 = query$27dom("input[data-code]"));
    if ((((pad$27456) !== false ? field$27457 : false)) !== false) {
      on_document$27dom(click$27dom, function (e) {
        let k$27459, key$27458, now$27460;
        (key$27458 = closest_of$27dom(e, "[data-key]"));
        if ((key$27458) !== false) {
          (k$27459 = data_of$27dom(key$27458, "key"));
          (now$27460 = value_of$27dom(field$27457));
          prevent_default$21$27dom(e);
          ($B["equal?"](k$27459, "back") ? set_field$21$27dom(field$27457, (($B["string-length"](now$27460) > 0) ? $B["substring"](now$27460, 0, ($B["string-length"](now$27460) - 1)) : "")) : (($B["string-length"](now$27460) < 12) ? set_field$21$27dom(field$27457, $B["string-append"](now$27460, k$27459)) : false));
          if (full$3f$27keypad(field$27457, pad$27456)) {
            return submit_form$21$27dom(field$27457);
          } else {
            return false;
          }
        } else {
          return false;
        }
      });
      return on$27dom(field$27457, input$27dom, function (e) {
        if (full$3f$27keypad(field$27457, pad$27456)) {
          return submit_form$21$27dom(field$27457);
        } else {
          return false;
        }
      });
    } else {
      return false;
    }
  });
  (frame_step$27picker = 0.041666666666666664);
  (each_in$27picker = function (v, f) {
    let loop$27461;
    (loop$27461 = function (i) {
      for (;;) {
        if ((i < $B["vector-length"](v))) {
          f($B["vector-ref"](v, i));
          const $t0 = (i + 1);
          i = $t0;
          continue;
        } else {
          return true;
        }
      }
    });
    return loop$27461(0);
  });
  (time_text$27picker = function (t) {
    let hours$27463, minutes$27464, n$27i244, n$27i245, n$27i246, s$27462, seconds$27465;
    const $c2 = $B["floor"](t);
    if (!Number.isInteger($c2)) throw $notInteger;
    (s$27462 = $c2);
    (hours$27463 = $B["quotient"](s$27462, 3600));
    (minutes$27464 = $B["quotient"]($B["remainder"](s$27462, 3600), 60));
    (seconds$27465 = $B["remainder"](s$27462, 60));
    if ((hours$27463 > 0)) {
      return $B["string-append"]($B["number->string"](hours$27463), ":", ((n$27i244 = minutes$27464), ((n$27i244 < 10) ? $B["string-append"]("0", $B["number->string"](n$27i244)) : $B["number->string"](n$27i244))), ":", ((n$27i245 = seconds$27465), ((n$27i245 < 10) ? $B["string-append"]("0", $B["number->string"](n$27i245)) : $B["number->string"](n$27i245))));
    } else {
      return $B["string-append"]($B["number->string"](minutes$27464), ":", ((n$27i246 = seconds$27465), ((n$27i246 < 10) ? $B["string-append"]("0", $B["number->string"](n$27i246)) : $B["number->string"](n$27i246))));
    }
  });
  (number_of$27picker = function (text, fallback) {
    let n$27466;
    (n$27466 = $B["string->number"](text));
    if ((n$27466) !== false) {
      return $theReal((n$27466 + 0.0));
    } else {
      return fallback;
    }
  });
  (pickers_work$27picker = function () {
    return each_in$27picker(query_all$27dom("[data-picker]"), picker_work$27picker);
  });
  (picker_work$27picker = function (p) {
    let box$27468, form$27470, frame$27471, handle$27469, stage$27467;
    (stage$27467 = query_in$27dom(p, "[data-p-stage]"));
    (box$27468 = query_in$27dom(p, "[data-p-box]"));
    (handle$27469 = query_in$27dom(p, "[data-p-handle]"));
    (form$27470 = query_in$27dom(p, "[data-p-form]"));
    (frame$27471 = ((query_in$27dom(p, "video")) !== false ? query_in$27dom(p, "video") : query_in$27dom(p, "img[data-p-frame]")));
    if ((((stage$27467) !== false ? ((box$27468) !== false ? ((handle$27469) !== false ? ((frame$27471) !== false ? form$27470 : false) : false) : false) : false)) !== false) {
      return picker_runs$27picker(p, stage$27467, box$27468, handle$27469, frame$27471, form$27470);
    } else {
      return false;
    }
  });
  (picker_runs$27picker = function (p, stage, box, handle, frame, form) {
    let aspect$27485, choose$27500, dragging$27486, draw$27496, duration$27480, fh$27484, file$27479, fit$27497, frame_h$27494, frame_w$27493, from_x$27487, from_y$27488, fw$27483, fx$27481, fy$27482, go_to$27499, has_video$27476, height_for$27495, label$27473, now$27492, picture$27478, play_button$27475, scrub$27472, set_button$27474, show_time$27498, start_w$27491, start_x$27489, start_y$27490, video$27477;
    (scrub$27472 = query_in$27dom(p, "[data-p-scrub]"));
    (label$27473 = query_in$27dom(p, "[data-p-time]"));
    (set_button$27474 = query_in$27dom(p, "[data-p-set]"));
    (play_button$27475 = query_in$27dom(p, "[data-p-play]"));
    (has_video$27476 = ((query_in$27dom(p, "video")) !== false ? true : false));
    (video$27477 = (has_video$27476 ? media_in$27media(p, "video") : false));
    (picture$27478 = query_in$27dom(p, "img[data-p-frame]"));
    (file$27479 = data_of$27dom(p, "file"));
    (duration$27480 = number_of$27picker(data_of$27dom(p, "duration"), 0.0));
    (fx$27481 = 0.0);
    (fy$27482 = 0.0);
    (fw$27483 = 1.0);
    (fh$27484 = 1.0);
    (aspect$27485 = 0.66666666666666663);
    (dragging$27486 = "");
    (from_x$27487 = 0.0);
    (from_y$27488 = 0.0);
    (start_x$27489 = 0.0);
    (start_y$27490 = 0.0);
    (start_w$27491 = 0.0);
    (now$27492 = number_of$27picker(((scrub$27472) !== false ? value_of$27dom(scrub$27472) : "0"), 0.0));
    (frame_w$27493 = function () {
      return $theReal($B["vector-ref"](rect_of$27dom(frame), 2));
    });
    (frame_h$27494 = function () {
      return $theReal($B["vector-ref"](rect_of$27dom(frame), 3));
    });
    (height_for$27495 = function (w) {
      let H$27502, W$27501, or$27value$27503;
      (W$27501 = frame_w$27493());
      (H$27502 = frame_h$27494());
      if (((or$27value$27503 = (W$27501 <= 0.0)), (or$27value$27503 ? or$27value$27503 : (H$27502 <= 0.0)))) {
        return w;
      } else {
        return ((w * W$27501) / (aspect$27485 * H$27502));
      }
    });
    (draw$27496 = function () {
      let H$27505, W$27504;
      (W$27504 = frame_w$27493());
      (H$27505 = frame_h$27494());
      if (((W$27504 > 0.0) ? (H$27505 > 0.0) : false)) {
        set_style$21$27dom(box, "left", $B["string-append"]($realText((fx$27481 * W$27504)), "px"));
        set_style$21$27dom(box, "top", $B["string-append"]($realText((fy$27482 * H$27505)), "px"));
        set_style$21$27dom(box, "width", $B["string-append"]($realText((fw$27483 * W$27504)), "px"));
        set_style$21$27dom(box, "height", $B["string-append"]($realText((fh$27484 * H$27505)), "px"));
        return set_hidden$21$27dom(box, false);
      } else {
        return false;
      }
    });
    (fit$27497 = function () {
      let h1$27507, h2$27509, w1$27506, w2$27508;
      (w1$27506 = 0.90000000000000002);
      (h1$27507 = height_for$27495(w1$27506));
      (w2$27508 = ((h1$27507 > 0.90000000000000002) ? (w1$27506 * (0.90000000000000002 / h1$27507)) : w1$27506));
      (h2$27509 = height_for$27495(w2$27508));
      (fw$27483 = w2$27508);
      (fh$27484 = h2$27509);
      (fx$27481 = ((1.0 - w2$27508) / 2.0));
      (fy$27482 = ((1.0 - h2$27509) / 2.0));
      return draw$27496();
    });
    (show_time$27498 = function (t) {
      (now$27492 = t);
      ((scrub$27472) !== false ? set_field$21$27dom(scrub$27472, $realText(t)) : false);
      if ((label$27473) !== false) {
        return set_text$21$27dom(label$27473, time_text$27picker(t));
      } else {
        return false;
      }
    });
    (go_to$27499 = function (t) {
      let hi$27i247, t2$27510;
      (t2$27510 = ((hi$27i247 = ((duration$27480 > 0.0) ? duration$27480 : t)), ((t < 0.0) ? 0.0 : ((t > hi$27i247) ? hi$27i247 : t))));
      show_time$27498(t2$27510);
      if (has_video$27476) {
        return seek$21$27media(video$27477, t2$27510);
      } else {
        if ((picture$27478) !== false) {
          return set_attribute$21$27dom(picture$27478, "src", $B["string-append"]("/edit/", file$27479, "/frame?t=", $realText(t2$27510)));
        } else {
          return false;
        }
      }
    });
    (choose$27500 = function (radio) {
      (aspect$27485 = number_of$27picker(data_of$27dom(radio, "aspect"), 0.66666666666666663));
      ((set_button$27474) !== false ? set_text$21$27dom(set_button$27474, $B["string-append"]("Set ", data_of$27dom(radio, "label"))) : false);
      return fit$27497();
    });
    each_in$27picker(query_all_in$27dom(p, "input[name=\"which\"]"), function (radio) {
      (checked$3f$27dom(radio) ? choose$27500(radio) : false);
      return on$27dom(radio, change$27dom, function (e) {
        return choose$27500(radio);
      });
    });
    on$27dom(frame, (has_video$27476 ? loadedmetadata$27media : load$27dom), function (e) {
      return fit$27497();
    });
    on_window$27page(resize$27page, function (e) {
      return draw$27496();
    });
    on$27dom(box, pointerdown$27dom, function (e) {
      prevent_default$21$27dom(e);
      capture_pointer$21$27dom(box, e);
      (dragging$27486 = ((closest_of$27dom(e, "[data-p-handle]")) !== false ? "size" : "move"));
      (from_x$27487 = pointer_x$27dom(e));
      (from_y$27488 = pointer_y$27dom(e));
      (start_x$27489 = fx$27481);
      (start_y$27490 = fy$27482);
      return (start_w$27491 = fw$27483);
    });
    on_document$27dom(pointermove$27dom, function (e) {
      let dx$27511, dy$27512, hh$27515, hi$27i249, hi$27i251, hi$27i253, most_w$27513, w$27514, w2$27516, x$27i248, x$27i250, x$27i252;
      if ($B["equal?"](dragging$27486, "")) {
        return false;
      } else {
        (dx$27511 = ((pointer_x$27dom(e) - from_x$27487) / frame_w$27493()));
        (dy$27512 = ((pointer_y$27dom(e) - from_y$27488) / frame_h$27494()));
        ($B["equal?"](dragging$27486, "move") ? ((fx$27481 = ((x$27i248 = (start_x$27489 + dx$27511)), (hi$27i249 = (1.0 - fw$27483)), ((x$27i248 < 0.0) ? 0.0 : ((x$27i248 > hi$27i249) ? hi$27i249 : x$27i248)))), (fy$27482 = ((x$27i250 = (start_y$27490 + dy$27512)), (hi$27i251 = (1.0 - fh$27484)), ((x$27i250 < 0.0) ? 0.0 : ((x$27i250 > hi$27i251) ? hi$27i251 : x$27i250))))) : ((most_w$27513 = (1.0 - fx$27481)), (w$27514 = ((x$27i252 = (start_w$27491 + dx$27511)), (hi$27i253 = most_w$27513), ((x$27i252 < 0.050000000000000003) ? 0.050000000000000003 : ((x$27i252 > hi$27i253) ? hi$27i253 : x$27i252)))), (hh$27515 = height_for$27495(w$27514)), (w2$27516 = (((fy$27482 + hh$27515) > 1.0) ? (w$27514 * ((1.0 - fy$27482) / hh$27515)) : w$27514)), (fw$27483 = w2$27516), (fh$27484 = height_for$27495(w2$27516))));
        return draw$27496();
      }
    });
    on_document$27dom(pointerup$27dom, function (e) {
      return (dragging$27486 = "");
    });
    ((scrub$27472) !== false ? on$27dom(scrub$27472, input$27dom, function (e) {
      if (has_video$27476) {
        return go_to$27499(number_of$27picker(value_of$27dom(scrub$27472), now$27492));
      } else {
        return show_time$27498(number_of$27picker(value_of$27dom(scrub$27472), now$27492));
      }
    }) : false);
    (((scrub$27472) !== false ? (has_video$27476 === false) : false) ? on$27dom(scrub$27472, change$27dom, function (e) {
      return go_to$27499(number_of$27picker(value_of$27dom(scrub$27472), now$27492));
    }) : false);
    each_in$27picker(query_all_in$27dom(p, "[data-p-step]"), function (b) {
      return on$27dom(b, click$27dom, function (e) {
        (has_video$27476 ? pause$21$27media(video$27477) : false);
        ((play_button$27475) !== false ? set_text$21$27dom(play_button$27475, "Play") : false);
        return go_to$27499(((has_video$27476 ? media_time$27media(video$27477) : now$27492) + (frame_step$27picker * number_of$27picker(data_of$27dom(b, "p-step"), 1.0))));
      });
    });
    (((has_video$27476 ? play_button$27475 : false)) !== false ? (on$27dom(play_button$27475, click$27dom, function (e) {
      if (media_paused$3f$27media(video$27477)) {
        play$21$27media(video$27477);
        return set_text$21$27dom(play_button$27475, "Pause");
      } else {
        pause$21$27media(video$27477);
        return set_text$21$27dom(play_button$27475, "Play");
      }
    }), on$27dom(video$27477, timeupdate$27media, function (e) {
      return show_time$27498(media_time$27media(video$27477));
    }), on$27dom(video$27477, loadedmetadata$27media, function (e) {
      return seek$21$27media(video$27477, now$27492);
    })) : false);
    on$27dom(form, submit$27dom, function (e) {
      let t$27517;
      (t$27517 = (has_video$27476 ? media_time$27media(video$27477) : now$27492));
      set_field$21$27dom(query_in$27dom(form, "input[name=\"t\"]"), $realText(t$27517));
      set_field$21$27dom(query_in$27dom(form, "input[name=\"x\"]"), $realText(fx$27481));
      set_field$21$27dom(query_in$27dom(form, "input[name=\"y\"]"), $realText(fy$27482));
      set_field$21$27dom(query_in$27dom(form, "input[name=\"w\"]"), $realText(fw$27483));
      return set_field$21$27dom(query_in$27dom(form, "input[name=\"h\"]"), $realText(fh$27484));
    });
    if ((frame_w$27493() > 0.0)) {
      return fit$27497();
    } else {
      return false;
    }
  });
  (series_views$27series = function () {
    return on_document$27dom(click$27dom, function (e) {
      let b$27518;
      (b$27518 = closest_of$27dom(e, "[data-series-view]"));
      if ((b$27518) !== false) {
        return cookie_set$21$27page("reel-series-view", data_of$27dom(b$27518, "series-view"), 31536000);
      } else {
        return false;
      }
    });
  });
  (outline$27subtitles = "0 0 3px #000,0 0 2px #000,1px 1px 2px #000");
  (subtitle_previews$27subtitles = function () {
    return on_document$27dom(change$27dom, function (e) {
      let chosen$27521, css$27523, cue$27522, preview$27520, select$27519;
      (select$27519 = closest_of$27dom(e, "select[data-cue]"));
      (preview$27520 = by_id$27dom("cue-preview"));
      if ((((select$27519) !== false ? preview$27520 : false)) !== false) {
        (chosen$27521 = query_in$27dom(select$27519, "option:checked"));
        (cue$27522 = data_of$27dom(select$27519, "cue"));
        if ((chosen$27521) !== false) {
          (css$27523 = data_of$27dom(chosen$27521, "css"));
          set_style$21$27dom(preview$27520, cue$27522, css$27523);
          if ($B["equal?"](cue$27522, "background-color")) {
            return set_style$21$27dom(preview$27520, "text-shadow", ($B["equal?"](css$27523, "transparent") ? outline$27subtitles : "none"));
          } else {
            return false;
          }
        } else {
          return false;
        }
      } else {
        return false;
      }
    });
  });
  connect$27socket();
  intro_plays$27intro();
  film_back$27back();
  playlists_add$27playlist();
  pop_out$27playlist();
  film_plays$27film();
  play_where$27where();
  ready_to_play$27ready();
  remote_controls$27remote();
  music_buttons$27music();
  players_start$27bar();
  pages_swap$27bar();
  search_as_typed$27search();
  filters_apply$27search();
  converting_refreshes$27search();
  photos_page$27photos();
  saver_runs$27saver();
  keypads_work$27keypad();
  pickers_work$27picker();
  series_views$27series();
  subtitle_previews$27subtitles();
});
