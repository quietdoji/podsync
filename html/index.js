/*
 * PodSync Afterglow Console.
 *
 * Security invariants:
 * - Zero third-party scripts, fonts, or inline styles (strict CSP: script-src 'self'; style-src 'self').
 * - All untrusted provider/feed metadata is rendered exclusively via DOM APIs & textContent.
 * - All external image URLs route through same-origin /thumbnail?url=... (img-src 'self' data:).
 * - Mutating calls include X-Podsync-Request: 1 / X-Scout-Request: 1 CSRF headers.
 */
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var WEB_SCHEMES = ['http:', 'https:'];
  var TOKEN_KEY = 'podsync_session_token';
  var RESUME_PREFIX = 'podsync_pos_';
  var SPEEDS = [1.0, 1.25, 1.5, 1.75, 2.0];

  var STATE_LABELS = {
    idle: 'NOMINAL',
    queued: 'QUEUED',
    syncing: 'SYNCING',
    completed: 'NOMINAL',
    completed_with_errors: 'PARTIAL ERRORS',
    no_new_episodes: 'NOMINAL',
    failed: 'FAILED',
    rate_limited: 'RATE LIMITED'
  };

  var state = {
    route: detectInitialRoute(),
    feedFilter: 'ALL',
    oldestFirst: false,
    expandedEpisodes: new Set(),
    formatFilter: 'all',
    searchQuery: '',
    scoutTab: 'added',

    episodes: [],
    feedsById: {},
    adminReachable: false,
    adminSync: { busy: false, feeds: [] },
    adminFeeds: [],
    expandedFailed: {},
    failedByFeed: {},

    scoutReachable: false,
    scoutStatus: null,
    scoutAdded: [],
    scoutFiltered: [],
    scoutByVideoId: {},
    scoutPeople: [],
    scoutChannels: [],
    scoutSettings: null,
    scoutModels: { reachable: false, models: [] },

    nowPlaying: null,
    speedIdx: 0,
    videoOpen: false,

    adminPollTimer: null,
    scoutPollTimer: null,
    toastTimer: null
  };

  function detectInitialRoute() {
    var p = window.location.pathname || '/';
    if (p.indexOf('/scout') === 0) return 'scout';
    if (p.indexOf('/admin') === 0) return 'admin';
    return 'episodes';
  }

  function routeToPath(route) {
    if (route === 'scout') return '/scout/';
    if (route === 'admin') return '/admin/';
    return '/';
  }

  function getSessionToken() {
    return sessionStorage.getItem(TOKEN_KEY) || '';
  }

  function safeHttpUrl(raw) {
    if (!raw) return '';
    try {
      var u = new URL(raw, window.location.href);
      return WEB_SCHEMES.indexOf(u.protocol) !== -1 ? u.href : '';
    } catch (_e) {
      return '';
    }
  }

  function relativizeServerUrl(raw) {
    if (!raw) return '';
    try {
      var u = new URL(raw, window.location.origin);
      if (WEB_SCHEMES.indexOf(u.protocol) === -1) return '';
      return window.location.origin + u.pathname + u.search;
    } catch (_e) {
      return '';
    }
  }

  function proxyThumbnail(raw) {
    var href = safeHttpUrl(raw);
    if (!href) return '';
    try {
      if (new URL(href).origin === window.location.origin) return href;
    } catch (_e) {
      return '';
    }
    return '/thumbnail?url=' + encodeURIComponent(href);
  }

  function toPlainText(raw) {
    if (!raw) return '';
    var doc = new DOMParser().parseFromString(raw, 'text/html');
    return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function dom(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        node.setAttribute(k, String(attrs[k]));
      });
    }
    return node;
  }

  function monogram(title) {
    var clean = (title || 'PS').replace(/[^A-Za-z0-9 ]/g, ' ').trim();
    var parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase() || 'PS';
  }

  function createCoverBox(imageUrl, label, mini) {
    var box = dom('div', mini ? 'cover-mini' : 'cover-box');
    var fallback = dom('span', '', monogram(label));
    if (imageUrl) {
      var img = dom('img');
      img.src = imageUrl;
      img.alt = label || 'Cover';
      img.loading = 'lazy';
      fallback.hidden = true;
      img.addEventListener('error', function () {
        img.hidden = true;
        fallback.hidden = false;
      });
      box.appendChild(img);
    }
    box.appendChild(fallback);
    return box;
  }

  function parseDurationSeconds(raw) {
    if (!raw) return 0;
    var s = String(raw).trim();
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    var parts = s.split(':').map(function (x) { return parseInt(x, 10) || 0; });
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return 0;
  }

  function formatDurationSeconds(sec) {
    var total = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var r = total % 60;
    if (h > 0) {
      return h + ':' + String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
    }
    return m + ':' + String(r).padStart(2, '0');
  }

  function formatSubs(n) {
    var v = Number(n) || 0;
    if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M subs';
    if (v >= 1000) return (v / 1000).toFixed(1) + 'K subs';
    return v + ' subs';
  }

  function formatShortDate(d) {
    if (!d || isNaN(d.getTime()) || d.getTime() <= 0) return '';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' • ' +
      d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function showToast(msg) {
    var box = document.getElementById('toast');
    box.textContent = msg;
    box.hidden = false;
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      box.hidden = true;
    }, 3800);
  }

  // --- API Helpers ---

  function adminFetch(method, path, bodyObj) {
    var headers = {};
    var tok = getSessionToken();
    if (tok) headers['Authorization'] = 'Bearer ' + tok;
    if (method !== 'GET' && method !== 'HEAD') {
      headers['X-Podsync-Request'] = '1';
    }
    if (bodyObj !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    return fetch('/admin' + path, {
      method: method,
      headers: headers,
      body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    }).then(function (resp) {
      if (resp.status === 401) {
        document.getElementById('unlockBtn').hidden = false;
      }
      return resp.json().catch(function () { return null; }).then(function (body) {
        return { status: resp.status, headers: resp.headers, body: body };
      });
    });
  }

  function scoutFetch(method, path, bodyObj) {
    var headers = { 'X-Scout-Request': '1' };
    var tok = getSessionToken();
    if (tok) headers['Authorization'] = 'Bearer ' + tok;
    if (bodyObj !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    return fetch('/scout/api' + path, {
      method: method,
      headers: headers,
      body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    }).then(function (resp) {
      if (resp.status === 401) {
        document.getElementById('unlockBtn').hidden = false;
      }
      return resp.json().catch(function () { return null; }).then(function (body) {
        return { status: resp.status, body: body };
      });
    });
  }

  // --- Feed & RSS Loading ---

  function parseOPMLFeedUrls(xmlText) {
    var doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    if (doc.querySelector('parsererror')) return [];
    var outlines = doc.querySelectorAll('outline[xmlUrl]');
    var out = [];
    outlines.forEach(function (node) {
      var xmlUrl = relativizeServerUrl(node.getAttribute('xmlUrl') || '');
      if (xmlUrl) {
        var fileMatch = xmlUrl.match(/\/([^/?#]+)\.xml$/i);
        out.push({
          id: fileMatch ? fileMatch[1] : (node.getAttribute('title') || 'feed'),
          title: node.getAttribute('title') || node.getAttribute('text') || 'Feed',
          xmlUrl: xmlUrl
        });
      }
    });
    return out;
  }

  function directChild(parent, tagName) {
    if (!parent || !parent.children) return null;
    for (var i = 0; i < parent.children.length; i++) {
      if (parent.children[i].tagName === tagName) return parent.children[i];
    }
    return null;
  }

  function directChildText(parent, tagName) {
    var node = directChild(parent, tagName);
    return node && node.textContent ? node.textContent.trim() : '';
  }

  function extractChannelImageUrl(ch) {
    var itunesImg = directChild(ch, 'itunes:image');
    var href = itunesImg && (itunesImg.getAttribute('href') || '').trim();
    if (href) return href;

    var chImg = directChild(ch, 'image');
    return chImg ? directChildText(chImg, 'url') : '';
  }

  function extractItemImageUrl(item) {
    var itunesImg = item.getElementsByTagName('itunes:image')[0] || item.querySelector('image[itunes]');
    var href = itunesImg && (itunesImg.getAttribute('href') || '').trim();
    if (href) return href;

    var mediaThumb = item.getElementsByTagName('media:thumbnail')[0];
    var thumbUrl = mediaThumb && (mediaThumb.getAttribute('url') || '').trim();
    if (thumbUrl) return thumbUrl;

    var mediaContents = item.getElementsByTagName('media:content');
    for (var i = 0; i < mediaContents.length; i++) {
      var mc = mediaContents[i];
      var medium = (mc.getAttribute('medium') || '').toLowerCase();
      var mtype = (mc.getAttribute('type') || '').toLowerCase();
      var murl = (mc.getAttribute('url') || '').trim();
      if (murl && (medium === 'image' || mtype.indexOf('image/') === 0)) return murl;
    }

    var plainImg = directChild(item, 'image');
    if (plainImg) {
      var plainHref = (plainImg.getAttribute('href') || '').trim();
      if (plainHref) return plainHref;
      var nestedUrl = directChildText(plainImg, 'url');
      if (nestedUrl) return nestedUrl;
      var txt = (plainImg.textContent || '').trim();
      if (txt) return txt;
    }
    return '';
  }

  function parseRSSFeed(xmlText, feedId, xmlUrl) {
    var doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    if (doc.querySelector('parsererror')) return null;
    var ch = doc.querySelector('channel');
    if (!ch) return null;

    var feedTitle = directChildText(ch, 'title') || feedId;
    var feedLink = directChildText(ch, 'link');
    var chCoverRaw = extractChannelImageUrl(ch);
    var feedCover = proxyThumbnail(chCoverRaw);

    var episodes = [];
    ch.querySelectorAll('item').forEach(function (item) {
      var enc = directChild(item, 'enclosure') || item.querySelector('enclosure');
      var encUrl = relativizeServerUrl((enc && enc.getAttribute('url')) || '');
      var encType = (enc && enc.getAttribute('type')) || '';
      var isVideo = encType.indexOf('video/') === 0 || /\.(mp4|m4v|webm|mkv)(\?|$)/i.test(encUrl);

      var epImgRaw = extractItemImageUrl(item);
      var durNode = item.getElementsByTagName('itunes:duration')[0] ||
        directChild(item, 'duration') ||
        item.querySelector('duration[itunes]');
      var durRaw = durNode && durNode.textContent ? durNode.textContent.trim() : '';
      var pubRaw = directChildText(item, 'pubDate');
      var pubDate = pubRaw ? new Date(pubRaw) : new Date(0);
      if (isNaN(pubDate.getTime())) pubDate = new Date(0);

      var guid = directChildText(item, 'guid') || encUrl;
      var authorNode = directChild(item, 'author') ||
        item.getElementsByTagName('itunes:author')[0] ||
        item.querySelector('author[itunes]');
      var author = authorNode && authorNode.textContent ? authorNode.textContent.trim() : '';

      episodes.push({
        key: feedId + ':' + guid,
        id: guid,
        feedId: feedId,
        feedTitle: feedTitle,
        feedLink: feedLink,
        feedUrl: xmlUrl,
        title: directChildText(item, 'title') || 'Untitled Episode',
        description: toPlainText(directChildText(item, 'description')),
        link: directChildText(item, 'link'),
        author: author,
        pubDate: pubDate,
        durationSec: parseDurationSeconds(durRaw),
        durationLabel: durRaw ? formatDurationSeconds(parseDurationSeconds(durRaw)) : '',
        image: proxyThumbnail(epImgRaw) || feedCover,
        enclosureUrl: encUrl,
        enclosureType: encType || (isVideo ? 'video/mp4' : 'audio/mpeg'),
        isVideo: isVideo
      });
    });

    return {
      id: feedId,
      title: feedTitle,
      cover: feedCover,
      link: feedLink,
      xmlUrl: xmlUrl,
      episodes: episodes
    };
  }

  function loadAllData() {
    var adminP = Promise.all([
      adminFetch('GET', '/sync').catch(function () { return { status: 0, body: null }; }),
      adminFetch('GET', '/feeds').catch(function () { return { status: 0, body: null }; })
    ]);

    var scoutP = Promise.all([
      scoutFetch('GET', '/status').catch(function () { return { status: 0, body: null }; }),
      scoutFetch('GET', '/episodes?status=added&limit=100').catch(function () { return { status: 0, body: null }; }),
      scoutFetch('GET', '/episodes?status=filtered&limit=100').catch(function () { return { status: 0, body: null }; }),
      scoutFetch('GET', '/people').catch(function () { return { status: 0, body: null }; }),
      scoutFetch('GET', '/channels').catch(function () { return { status: 0, body: null }; }),
      scoutFetch('GET', '/settings').catch(function () { return { status: 0, body: null }; }),
      scoutFetch('GET', '/ollama/models').catch(function () { return { status: 0, body: null }; })
    ]);

    var opmlP = fetch('/podsync.opml', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.text() : ''; })
      .catch(function () { return ''; });

    return Promise.all([adminP, scoutP, opmlP]).then(function (results) {
      var aRes = results[0];
      var sRes = results[1];
      var opmlXml = results[2];

      if (aRes[0].status === 200 && aRes[0].body) {
        state.adminReachable = true;
        state.adminSync = aRes[0].body;
      }
      if (aRes[1].status === 200 && Array.isArray(aRes[1].body)) {
        state.adminReachable = true;
        state.adminFeeds = aRes[1].body;
      }

      if (sRes[0].status === 200 && sRes[0].body) {
        state.scoutReachable = true;
        state.scoutStatus = sRes[0].body;
        state.scoutAdded = (sRes[1].body && sRes[1].body.episodes) || [];
        state.scoutFiltered = (sRes[2].body && sRes[2].body.episodes) || [];
        state.scoutPeople = (sRes[3].body && sRes[3].body.people) || [];
        state.scoutChannels = (sRes[4].body && sRes[4].body.channels) || [];
        state.scoutSettings = (sRes[5].body && sRes[5].body.settings) || null;
        state.scoutModels = sRes[6].body || { reachable: false, models: [] };

        var byVid = {};
        state.scoutAdded.forEach(function (ep) {
          byVid[ep.video_id] = ep;
        });
        state.scoutByVideoId = byVid;
      } else {
        state.scoutReachable = false;
      }

      // Build unified list of feed XML targets from BOTH /admin/feeds (covers opml=false too) and OPML
      var targetsById = {};
      parseOPMLFeedUrls(opmlXml).forEach(function (item) {
        targetsById[item.id] = item;
      });
      state.adminFeeds.forEach(function (af) {
        if (!targetsById[af.id]) {
          targetsById[af.id] = {
            id: af.id,
            title: af.title || af.id,
            xmlUrl: window.location.origin + '/' + encodeURIComponent(af.id) + '.xml'
          };
        }
      });

      var feedTargets = Object.keys(targetsById).map(function (k) { return targetsById[k]; });
      return Promise.all(feedTargets.map(function (ft) {
        return fetch(ft.xmlUrl, { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.text() : ''; })
          .then(function (xml) { return xml ? parseRSSFeed(xml, ft.id, ft.xmlUrl) : null; })
          .catch(function () { return null; });
      }));
    }).then(function (parsedFeeds) {
      var allEps = [];
      var feedsMap = {};

      // Seed from adminFeeds first so even empty feeds appear with DB metadata
      state.adminFeeds.forEach(function (af) {
        feedsMap[af.id] = {
          id: af.id,
          title: af.title || af.id,
          author: af.author || '',
          cover: proxyThumbnail(af.cover_art || ''),
          provider: af.provider || '',
          format: af.format || '',
          updatePeriod: af.update_period || '',
          episodeCount: af.episode_count || 0,
          failedCount: af.failed_count || 0,
          xmlUrl: window.location.origin + '/' + encodeURIComponent(af.id) + '.xml'
        };
      });

      parsedFeeds.forEach(function (pf) {
        if (!pf) return;
        var existing = feedsMap[pf.id] || { id: pf.id };
        existing.title = existing.title && existing.title !== pf.id ? existing.title : pf.title;
        existing.cover = existing.cover || pf.cover;
        existing.xmlUrl = pf.xmlUrl;
        existing.episodeCount = pf.episodes.length;
        feedsMap[pf.id] = existing;

        pf.episodes.forEach(function (ep) {
          ep.feedTitle = existing.title || ep.feedTitle;
          allEps.push(ep);
        });
      });

      allEps.sort(function (a, b) {
        return b.pubDate.getTime() - a.pubDate.getTime();
      });

      state.feedsById = feedsMap;
      state.episodes = allEps;

      document.getElementById('episodesLoading').hidden = true;
      document.getElementById('episodesError').hidden = true;

      schedulePolling();
      renderAll();
    }).catch(function (err) {
      document.getElementById('episodesLoading').hidden = true;
      var errBox = document.getElementById('episodesError');
      errBox.textContent = 'Could not load feed data: ' + (err && err.message ? err.message : 'network error');
      errBox.hidden = false;
    });
  }

  function schedulePolling() {
    if (state.adminPollTimer) {
      clearTimeout(state.adminPollTimer);
      state.adminPollTimer = null;
    }
    if (state.adminReachable && state.adminSync && state.adminSync.busy) {
      state.adminPollTimer = setTimeout(function () {
        adminFetch('GET', '/sync').then(function (res) {
          if (res.status === 200 && res.body) {
            var wasBusy = state.adminSync.busy;
            state.adminSync = res.body;
            if (wasBusy && !res.body.busy) {
              loadAllData();
              return;
            }
            renderHeaderAndHero();
            if (state.route === 'admin') renderAdminView();
            schedulePolling();
          }
        });
      }, 2000);
    }

    if (state.scoutPollTimer) {
      clearTimeout(state.scoutPollTimer);
      state.scoutPollTimer = null;
    }
    if (state.scoutReachable && state.scoutStatus && state.scoutStatus.scanning) {
      state.scoutPollTimer = setTimeout(function () {
        scoutFetch('GET', '/status').then(function (res) {
          if (res.status === 200 && res.body) {
            var wasScanning = state.scoutStatus.scanning;
            state.scoutStatus = res.body;
            if (wasScanning && !res.body.scanning) {
              showToast('Scout scan completed');
              loadAllData();
              return;
            }
            renderHeaderAndHero();
            if (state.route === 'scout') renderScoutView();
            schedulePolling();
          }
        });
      }, 2500);
    }
  }

  // --- Navigation ---

  function setRoute(route, pushHistory) {
    state.route = route;
    if (pushHistory) {
      var targetPath = routeToPath(route);
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ route: route }, '', targetPath);
      }
    }
    renderAll();
  }

  // Static decorative waveform. Draw once, independently of feed polling.
  function drawWave() {
    var wave = document.getElementById('wave');
    for (var n = 0; n < 47; n++) {
      var t = n / 46;
      var points = [];
      for (var x = 0; x <= 680; x += 3) {
        var envelope = Math.exp(-Math.pow((x - 430) / 161, 2));
        var y = 83 + (t - 0.5) * 19 + 16 * Math.sin(x / 53 + t * 3) +
          envelope * (41 * Math.sin(x / 38 + t * 4) + 19 * Math.cos(x / 22 - t * 2));
        points.push(x + ',' + y.toFixed(1));
      }
      wave.appendChild(svgEl('polyline', {
        points: points.join(' '), stroke: n < 8 ? '#ff9659' : '#ff581b', opacity: 0.8 - n * 0.012
      }));
    }
  }

  function renderHeaderAndHero() {
    document.querySelectorAll('.nav-item').forEach(function (btn) {
      if (btn.dataset.route === state.route) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    var titles = { episodes: 'Recent downloads', scout: 'Scout Radar', admin: 'Sync Control' };
    document.getElementById('viewTitle').textContent = titles[state.route];
    document.getElementById('scanAndSyncBtn').disabled = !state.adminReachable && !state.scoutReachable;

    var latest = 0;
    var failed = Object.values(state.feedsById).some(function (f) { return f.failedCount > 0; });
    (state.adminSync.feeds || []).forEach(function (feed) {
      if (feed.failed || feed.state === 'failed') failed = true;
      var end = Date.parse(feed.finished_at);
      if (end > latest) latest = end;
    });
    var label = 'Refresh library';
    if (latest) {
      var minutes = Math.floor((Date.now() - latest) / 60000);
      label = 'Last sync ' + (minutes < 1 ? 'just now' : minutes < 60 ? minutes + ' min ago' :
        new Date(latest).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
    }
    if (state.adminSync.busy) label = 'Syncing feeds…';
    else if (state.scoutStatus && state.scoutStatus.scanning) label = 'Scanning…';
    if (failed) label += ' · Check Sync Control';
    var status = document.getElementById('syncStatus');
    status.textContent = label;
    status.classList.toggle('warning', failed);
  }

  function publishedHeading(date) {
    var today = new Date();
    var yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    var title = date.toDateString() === today.toDateString() ? 'Today' :
      date.toDateString() === yesterday.toDateString() ? 'Yesterday' :
      date.toLocaleDateString([], { weekday: 'long' });
    var heading = dom('h2', 'date-heading', date.getTime() ? title : 'Undated');
    if (date.getTime()) heading.appendChild(dom('span', '', date.toLocaleDateString('en-GB', {
      day: 'numeric', month: 'short', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric'
    })));
    return heading;
  }

  function renderEpisodesView() {
    var select = document.getElementById('feedSelect');
    select.replaceChildren(new Option('All feeds', 'ALL'));
    Object.keys(state.feedsById).sort().forEach(function (id) {
      select.add(new Option(state.feedsById[id].title || id, id));
    });
    if (!state.feedsById[state.feedFilter]) state.feedFilter = 'ALL';
    select.value = state.feedFilter;
    var order = document.getElementById('order');
    order.title = state.oldestFirst ? 'Oldest first' : 'Newest first';
    order.setAttribute('aria-label', 'Publication date: ' + order.title + '. Reverse order');
    order.querySelector('span').textContent = order.title;

    document.querySelectorAll('#episodeFormatChips .chip').forEach(function (btn) {
      var selected = btn.dataset.format === state.formatFilter;
      btn.classList.toggle('is-active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });

    var q = state.searchQuery.toLowerCase();
    var filtered = state.episodes.filter(function (ep) {
      if (state.feedFilter !== 'ALL' && ep.feedId !== state.feedFilter) return false;
      if (state.formatFilter === 'audio' && ep.isVideo) return false;
      if (state.formatFilter === 'video' && !ep.isVideo) return false;
      if (q) {
        var scoutMatch = state.scoutByVideoId[ep.id];
        var guest = (scoutMatch && scoutMatch.matched_person) || '';
        var hay = (ep.title + ' ' + ep.feedTitle + ' ' + ep.author + ' ' + ep.description + ' ' + guest).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    var listEl = document.getElementById('episodesList');
    listEl.replaceChildren();

    if (filtered.length === 0) {
      listEl.appendChild(dom('div', 'empty-card', 'No episodes match the current filter.'));
      return;
    }

    var media = document.getElementById('mediaElement');
    if (state.oldestFirst) filtered.reverse();
    var previousDay;
    filtered.forEach(function (ep) {
      var day = ep.pubDate.toDateString();
      if (day !== previousDay) listEl.appendChild(publishedHeading(ep.pubDate));
      previousDay = day;
      var isCurrent = state.nowPlaying && state.nowPlaying.key === ep.key;
      var isActivelyPlaying = isCurrent && !media.paused;

      var card = dom('article', 'ep-card' + (isCurrent ? ' is-playing' : ''));

      var play = dom('button', 'artwork');
      play.title = isActivelyPlaying ? 'Pause' : 'Play';
      play.setAttribute('aria-label', play.title + ' ' + ep.title);
      play.disabled = !ep.enclosureUrl;
      play.appendChild(createCoverBox(ep.image, ep.feedTitle, false));
      play.appendChild(dom('span', 'overlay', isActivelyPlaying ? '❚❚' : '▶'));
      play.addEventListener('click', function () { playOrToggleEpisode(ep); });
      card.appendChild(play);

      var body = dom('div', 'summary');
      var title = dom('button', 'episode-title', ep.title);
      var feed = dom('button', 'source', ep.feedTitle);
      feed.title = 'Filter by feed';
      feed.addEventListener('click', function () {
        state.feedFilter = ep.feedId;
        renderEpisodesView();
      });
      body.append(title, feed);
      card.appendChild(body);
      var duration = dom('span', 'duration', ep.durationLabel || '—');
      duration.title = ep.isVideo ? 'Video' : 'Audio';
      var glyph = svgEl('svg', { width: 16, height: 16, viewBox: '0 0 24 24' });
      glyph.appendChild(svgEl('path', { d: ep.isVideo ? 'M3 6h12v12H3zM15 10l6-3v10l-6-3' : 'M3 10v4m4-8v12m5-16v20m5-15v10m4-7v4' }));
      duration.prepend(glyph);
      var time = dom('time', 'published', ep.pubDate.getTime() ?
        ep.pubDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
      time.title = 'Publication time';
      var more = dom('button', 'more', '•••');
      more.setAttribute('aria-label', 'Details for ' + ep.title);
      card.append(duration, time, more);

      var details = dom('div', 'episode-details');
      details.hidden = !state.expandedEpisodes.has(ep.key);
      more.setAttribute('aria-expanded', String(!details.hidden));
      title.setAttribute('aria-expanded', String(!details.hidden));
      function toggleDetails() {
        details.hidden = !details.hidden;
        if (details.hidden) state.expandedEpisodes.delete(ep.key);
        else state.expandedEpisodes.add(ep.key);
        more.setAttribute('aria-expanded', String(!details.hidden));
        title.setAttribute('aria-expanded', String(!details.hidden));
      }
      more.addEventListener('click', toggleDetails);
      title.addEventListener('click', toggleDetails);
      if (ep.author) details.appendChild(dom('strong', '', ep.author));
      if (ep.description) details.appendChild(dom('p', '', ep.description));
      var acts = dom('div', 'ep-actions');
      var scout = state.scoutByVideoId[ep.id];
      if (scout && scout.matched_person) {
        var guest = dom('button', 'tag-chip tag-scout', '✦ ' + scout.matched_person);
        guest.addEventListener('click', function () {
          state.scoutTab = 'added';
          setRoute('scout', true);
        });
        acts.appendChild(guest);
      }
      var href = safeHttpUrl(ep.link);
      if (href) {
        var source = dom('a', 'btn btn-secondary btn-xs', 'Original');
        source.href = href;
        source.target = '_blank';
        source.rel = 'noopener noreferrer';
        acts.appendChild(source);
      }
      if (ep.enclosureUrl) {
        var dl = dom('a', 'btn btn-secondary btn-xs', 'Download');
        dl.href = ep.enclosureUrl;
        dl.target = '_blank';
        dl.rel = 'noopener noreferrer';
        dl.title = 'Download media file';
        acts.appendChild(dl);
      }

      var opsBtn = dom('button', 'btn btn-secondary btn-xs', 'Feed ops →');
      opsBtn.type = 'button';
      opsBtn.addEventListener('click', function () {
        setRoute('admin', true);
      });
      acts.appendChild(opsBtn);

      if (state.adminReachable && ep.id) {
        var delBtn = dom('button', 'btn btn-danger btn-xs', 'Delete');
        delBtn.type = 'button';
        delBtn.title = 'Delete episode from feed';
        delBtn.addEventListener('click', function () {
          if (!window.confirm('Delete "' + ep.title + '" from ' + ep.feedTitle + '?')) return;
          adminFetch('DELETE', '/feeds/' + encodeURIComponent(ep.feedId) + '/episodes/' + encodeURIComponent(ep.id))
            .then(function (res) {
              if (res.status === 200 || res.status === 204) {
                showToast('Deleted episode');
                loadAllData();
              } else {
                showToast('Delete failed (HTTP ' + res.status + ')');
              }
            });
        });
        acts.appendChild(delBtn);
      }

      details.appendChild(acts);
      card.appendChild(details);
      listEl.appendChild(card);
    });
  }

  // --- View 2: Scout Radar ---

  function renderScoutEpisodeCard(ep, mode) {
    var card = dom('article', 'scout-card');
    var thumbWrap = dom('div', 'scout-thumb');
    var pThumb = proxyThumbnail(ep.thumbnail_url || '');
    if (pThumb) {
      var img = dom('img');
      img.src = pThumb;
      img.alt = ep.title || '';
      img.loading = 'lazy';
      thumbWrap.appendChild(img);
    }
    thumbWrap.appendChild(dom('span', 'scout-dur', formatDurationSeconds(ep.duration_sec)));
    card.appendChild(thumbWrap);

    var body = dom('div', 'ep-body');
    var topRow = dom('div', 'filter-bar');
    var meta = dom('div', 'ep-meta-row');
    meta.appendChild(dom('strong', '', ep.channel_title || ep.channel_id));
    meta.appendChild(dom('span', '', '• ' + formatSubs(ep.subscriber_count)));
    var published = ep.published_at ? new Date(ep.published_at) : null;
    var publishedText = formatShortDate(published);
    if (publishedText) {
      var pubEl = dom('time', 'scout-published', '• ' + publishedText);
      pubEl.dateTime = published.toISOString();
      pubEl.title = 'Published ' + published.toLocaleString();
      meta.appendChild(pubEl);
    }
    if (ep.matched_person) {
      meta.appendChild(dom('span', 'tag-chip tag-scout', '✦ ' + ep.matched_person));
    }
    if (ep.channel_policy === 'trusted_matching' || ep.channel_policy === 'trusted_all') {
      meta.appendChild(dom('span', 'status-pill pill-ok', ep.channel_policy === 'trusted_all' ? 'TRUSTED ALL' : 'TRUSTED MATCH'));
    } else if (ep.channel_policy === 'blocked') {
      meta.appendChild(dom('span', 'status-pill pill-bad', 'BLOCKED'));
    }
    topRow.appendChild(meta);

    if (mode === 'added') {
      var downloadedEp = state.episodes.find(function (item) { return item.id === ep.video_id; });
      if (downloadedEp && downloadedEp.enclosureUrl) {
        var playNow = dom('button', 'btn btn-accent btn-xs', '▶ Ready — Play Now');
        playNow.type = 'button';
        playNow.addEventListener('click', function () {
          playOrToggleEpisode(downloadedEp);
        });
        topRow.appendChild(playNow);
      } else {
        var syncWait = dom('button', 'btn btn-secondary btn-xs', '⟳ Syncing in Control →');
        syncWait.type = 'button';
        syncWait.addEventListener('click', function () {
          setRoute('admin', true);
        });
        topRow.appendChild(syncWait);
      }
    }
    body.appendChild(topRow);

    var h3 = dom('h3', 'ep-title');
    var vUrl = safeHttpUrl(ep.video_url);
    if (vUrl) {
      var link = dom('a', '', ep.title);
      link.href = vUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      h3.appendChild(link);
    } else {
      h3.textContent = ep.title;
    }
    body.appendChild(h3);

    var reason = [ep.filter_source, ep.filter_reason].filter(Boolean).join(' — ');
    if (reason) {
      body.appendChild(dom('div', 'scout-reason', reason));
    }

    var acts = dom('div', 'ep-actions');
    if (mode === 'added') {
      var blockBtn = dom('button', 'btn btn-danger btn-xs', 'Block Channel & Purge');
      blockBtn.type = 'button';
      blockBtn.addEventListener('click', function () {
        if (!window.confirm('Block "' + ep.channel_title + '" forever and purge its episodes?')) return;
        scoutFetch('PUT', '/channels/' + encodeURIComponent(ep.channel_id), {
          policy: 'blocked',
          channel_title: ep.channel_title,
          purge_existing: true
        }).then(function (r) {
          if (r.status === 200) {
            showToast('Blocked ' + ep.channel_title);
            loadAllData();
          }
        });
      });
      acts.appendChild(blockBtn);

      if (ep.channel_policy !== 'trusted_matching' && ep.channel_policy !== 'trusted_all') {
        var trustBtn = dom('button', 'btn btn-ok btn-xs', 'Trust Channel');
        trustBtn.type = 'button';
        trustBtn.addEventListener('click', function () {
          scoutFetch('PUT', '/channels/' + encodeURIComponent(ep.channel_id), {
            policy: 'trusted_matching',
            channel_title: ep.channel_title
          }).then(function () {
            showToast('Trusted ' + ep.channel_title);
            loadAllData();
          });
        });
        acts.appendChild(trustBtn);
      }

      var remBtn = dom('button', 'btn btn-secondary btn-xs', 'Remove Episode Only');
      remBtn.type = 'button';
      remBtn.addEventListener('click', function () {
        scoutFetch('POST', '/episodes/' + encodeURIComponent(ep.video_id) + '/purge')
          .then(function () {
            showToast('Removed episode');
            loadAllData();
          });
      });
      acts.appendChild(remBtn);
    } else {
      var grabBtn = dom('button', 'btn btn-accent btn-xs', '+ Grab Anyway');
      grabBtn.type = 'button';
      grabBtn.addEventListener('click', function () {
        scoutFetch('POST', '/episodes/' + encodeURIComponent(ep.video_id) + '/grab', { trust_channel: false })
          .then(function () {
            showToast('Rescued episode into Auto Podcasts');
            loadAllData();
          });
      });
      acts.appendChild(grabBtn);

      var grabTrustBtn = dom('button', 'btn btn-ok btn-xs', 'Grab + Trust Channel');
      grabTrustBtn.type = 'button';
      grabTrustBtn.addEventListener('click', function () {
        scoutFetch('POST', '/episodes/' + encodeURIComponent(ep.video_id) + '/grab', {
          trust_channel: true,
          trust_mode: 'trusted_matching'
        }).then(function () {
          showToast('Rescued episode & trusted channel');
          loadAllData();
        });
      });
      acts.appendChild(grabTrustBtn);

      if (ep.channel_policy !== 'blocked') {
        var blkOnly = dom('button', 'btn btn-danger btn-xs', 'Block Channel');
        blkOnly.type = 'button';
        blkOnly.addEventListener('click', function () {
          scoutFetch('PUT', '/channels/' + encodeURIComponent(ep.channel_id), {
            policy: 'blocked',
            channel_title: ep.channel_title,
            purge_existing: false
          }).then(function () {
            showToast('Blocked ' + ep.channel_title);
            loadAllData();
          });
        });
        acts.appendChild(blkOnly);
      }
    }
    body.appendChild(acts);
    card.appendChild(body);
    return card;
  }

  function renderScoutView() {
    var offline = document.getElementById('scoutOfflineNotice');
    offline.hidden = state.scoutReachable;

    document.querySelectorAll('#scoutSubTabs .chip').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-scout-tab') === state.scoutTab);
    });
    document.getElementById('scoutPanelAdded').hidden = !state.scoutReachable || state.scoutTab !== 'added';
    document.getElementById('scoutPanelFiltered').hidden = !state.scoutReachable || state.scoutTab !== 'filtered';
    document.getElementById('scoutPanelRules').hidden = !state.scoutReachable || state.scoutTab !== 'rules';

    if (!state.scoutReachable) return;

    var st = state.scoutStatus;
    document.getElementById('scoutTabCountAdded').textContent = String((st && st.counts && st.counts.added) || 0);
    document.getElementById('scoutTabCountFiltered').textContent = String((st && st.counts && st.counts.filtered) || 0);

    var scanBtn = document.getElementById('scoutScanNowBtn');
    scanBtn.disabled = !!(st && st.scanning);
    scanBtn.textContent = (st && st.scanning) ? '⟳ Scanning…' : '+ Scan YouTube Now';

    if (st && st.latest_scan) {
      document.getElementById('scoutScanMeta').textContent =
        'Last scan: +' + st.latest_scan.added + ' added, ' + st.latest_scan.filtered + ' deflected';
    }

    var q = state.searchQuery.toLowerCase();
    var filterFn = function (ep) {
      if (!q) return true;
      var hay = ((ep.title || '') + ' ' + (ep.channel_title || '') + ' ' + (ep.matched_person || '')).toLowerCase();
      return hay.indexOf(q) !== -1;
    };

    var addedEl = document.getElementById('scoutAddedList');
    addedEl.replaceChildren();
    var aItems = state.scoutAdded.filter(filterFn);
    if (!aItems.length) {
      addedEl.appendChild(dom('div', 'empty-card', 'No episodes in Added matching your filter.'));
    } else {
      aItems.forEach(function (ep) { addedEl.appendChild(renderScoutEpisodeCard(ep, 'added')); });
    }

    var filtEl = document.getElementById('scoutFilteredList');
    filtEl.replaceChildren();
    var fItems = state.scoutFiltered.filter(filterFn);
    if (!fItems.length) {
      filtEl.appendChild(dom('div', 'empty-card', 'No filtered videos matching your filter.'));
    } else {
      fItems.forEach(function (ep) { filtEl.appendChild(renderScoutEpisodeCard(ep, 'filtered')); });
    }

    // Rules: People
    var pRoot = document.getElementById('scoutPeopleList');
    pRoot.replaceChildren();
    if (!state.scoutPeople.length) {
      pRoot.appendChild(dom('div', 'empty-card', 'No watched guests configured yet.'));
    } else {
      state.scoutPeople.forEach(function (p) {
        var row = dom('div', 'rule-row');
        var info = dom('div');
        info.appendChild(dom('strong', '', p.name));
        info.appendChild(dom('div', 'muted-meta',
          'Query: ' + p.query + ' • Min ' + Math.round(p.min_duration_sec / 60) + 'm • Max ' + p.max_age_days + 'd'));
        row.appendChild(info);

        var btns = dom('div', 'row-actions');
        var tog = dom('button', 'btn btn-xs ' + (p.enabled ? 'btn-ok' : 'btn-secondary'), p.enabled ? 'Enabled' : 'Paused');
        tog.type = 'button';
        tog.addEventListener('click', function () {
          scoutFetch('PUT', '/people/' + p.id, { enabled: !p.enabled }).then(function () { loadAllData(); });
        });
        var del = dom('button', 'btn btn-danger btn-xs', 'Delete');
        del.type = 'button';
        del.addEventListener('click', function () {
          if (!window.confirm('Stop watching "' + p.name + '"?')) return;
          scoutFetch('DELETE', '/people/' + p.id).then(function () { loadAllData(); });
        });
        btns.appendChild(tog);
        btns.appendChild(del);
        row.appendChild(btns);
        pRoot.appendChild(row);
      });
    }

    // Rules: Settings & Models
    if (state.scoutSettings) {
      var s = state.scoutSettings;
      document.getElementById('ollamaEnabled').checked = !!s.ollama_enabled;
      document.getElementById('fallbackMinSubs').value = String(s.fallback_min_subscribers);
      document.getElementById('scanIntervalMins').value = String(s.scan_interval_minutes);
      document.getElementById('clipDedupeDays').value = String(s.clip_dedupe_days !== undefined ? s.clip_dedupe_days : 5);

      var mSel = document.getElementById('ollamaModel');
      mSel.replaceChildren();
      var seen = {};
      document.getElementById('ollamaReachableTag').textContent = state.scoutModels.reachable ? '(online)' : '(offline)';
      (state.scoutModels.models || []).forEach(function (m) {
        seen[m.name] = true;
        var opt = dom('option', '', m.name + ' (' + m.size_gb + ' GB)');
        opt.value = m.name;
        if (m.name === s.ollama_model) opt.selected = true;
        mSel.appendChild(opt);
      });
      if (s.ollama_model && !seen[s.ollama_model]) {
        var fallbackOpt = dom('option', '', s.ollama_model + ' (configured)');
        fallbackOpt.value = s.ollama_model;
        fallbackOpt.selected = true;
        mSel.appendChild(fallbackOpt);
      }
    }

    // Rules: Managed Channels
    var cRoot = document.getElementById('scoutChannelsList');
    cRoot.replaceChildren();
    if (!state.scoutChannels.length) {
      cRoot.appendChild(dom('div', 'empty-card', 'No custom channel policies yet.'));
    } else {
      state.scoutChannels.forEach(function (ch) {
        var row = dom('div', 'rule-row');
        var info = dom('div');
        info.appendChild(dom('strong', '', ch.channel_title));
        info.appendChild(dom('div', 'muted-meta', ch.channel_id + ' • ' + formatSubs(ch.subscriber_count)));
        row.appendChild(info);

        var sel = dom('select');
        [
          ['trusted_matching', 'Trust (matching guests)'],
          ['trusted_all', 'Trust (all uploads)'],
          ['blocked', 'Blocked'],
          ['neutral', 'Neutral (remove rule)']
        ].forEach(function (pair) {
          var o = dom('option', '', pair[1]);
          o.value = pair[0];
          if (ch.policy === pair[0]) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener('change', function () {
          var nextPol = sel.value;
          scoutFetch('PUT', '/channels/' + encodeURIComponent(ch.channel_id), {
            policy: nextPol,
            channel_title: ch.channel_title,
            purge_existing: nextPol === 'blocked'
          }).then(function () {
            showToast('Updated ' + ch.channel_title);
            loadAllData();
          });
        });
        row.appendChild(sel);
        cRoot.appendChild(row);
      });
    }
  }

  // --- View 3: Sync Control + 12-Week Heatmap ---

  function pillClassForState(st, failedCount) {
    if (st === 'failed') return 'pill-bad';
    if (st === 'syncing' || st === 'queued' || st === 'rate_limited' || st === 'completed_with_errors' || failedCount > 0) {
      return 'pill-warn';
    }
    return 'pill-ok';
  }

  function progressForFeed(st, failedCount) {
    if (st === 'syncing') return 62;
    if (st === 'queued') return 24;
    if (st === 'failed') return 15;
    if (failedCount > 0 || st === 'completed_with_errors') return 45;
    return 100;
  }

  function toggleFailedDrawer(feedId) {
    if (state.expandedFailed[feedId]) {
      delete state.expandedFailed[feedId];
      renderAdminView();
      return;
    }
    state.expandedFailed[feedId] = true;
    adminFetch('GET', '/feeds/' + encodeURIComponent(feedId) + '/episodes/failed').then(function (res) {
      if (res.status === 200 && res.body) {
        state.failedByFeed[feedId] = res.body;
      }
      renderAdminView();
    });
  }

  function renderAdminView() {
    var listEl = document.getElementById('adminFeedsList');
    listEl.replaceChildren();

    var syncById = {};
    ((state.adminSync && state.adminSync.feeds) || []).forEach(function (sf) {
      syncById[sf.id] = sf;
    });

    var ids = Object.keys(state.feedsById).sort(function (a, b) {
      // Priority order: syncing/queued/failed feeds first, then AutoPodcasts, then alphabetical
      var sa = syncById[a] || {};
      var sb = syncById[b] || {};
      var fa = (state.feedsById[a].failedCount || 0) + (sa.state === 'syncing' || sa.state === 'queued' ? 10 : 0);
      var fb = (state.feedsById[b].failedCount || 0) + (sb.state === 'syncing' || sb.state === 'queued' ? 10 : 0);
      if (fa !== fb) return fb - fa;
      if (a === 'AutoPodcasts') return -1;
      if (b === 'AutoPodcasts') return 1;
      return a.localeCompare(b);
    });

    document.getElementById('adminSummaryLine').textContent =
      ids.length + ' feeds managed • ' + (state.adminSync && state.adminSync.busy ? 'Active run in progress' : 'Scheduler idle');

    if (!ids.length) {
      listEl.appendChild(dom('div', 'empty-card', 'No feeds configured or Admin API locked.'));
    }

    var query = state.searchQuery.toLowerCase();
    ids = ids.filter(function (id) {
      return (id + ' ' + state.feedsById[id].title).toLowerCase().includes(query);
    });
    if (query && !ids.length) listEl.appendChild(dom('div', 'empty-card', 'No feeds match your search.'));
    ids.forEach(function (fid, idx) {
      var meta = state.feedsById[fid];
      var sf = syncById[fid] || { id: fid, state: 'idle' };
      var failedCount = Math.max(meta.failedCount || 0, sf.failed || 0);
      var isScout = fid === 'AutoPodcasts' || meta.provider === 'localjson';

      var strip = dom('div', 'feed-strip');
      var main = dom('div', 'feed-strip-main');

      var left = dom('div', 'feed-strip-left');
      left.appendChild(dom('span', 'rank-badge', String(idx + 1)));
      left.appendChild(createCoverBox(meta.cover, meta.title || fid, true));

      var info = dom('div', 'feed-strip-info');
      var titleRow = dom('div', 'feed-strip-title-row');
      titleRow.appendChild(dom('span', 'feed-strip-name', meta.title || fid));
      if (meta.title && meta.title !== fid) {
        titleRow.appendChild(dom('span', 'tag-chip', fid));
      }
      var stLabel = failedCount > 0 && sf.state !== 'syncing' && sf.state !== 'queued'
        ? '● ' + failedCount + ' RETRYING'
        : '● ' + (STATE_LABELS[sf.state] || sf.state.toUpperCase());
      titleRow.appendChild(dom('span', 'status-pill ' + pillClassForState(sf.state, failedCount), stLabel));
      info.appendChild(titleRow);

      var subParts = [
        (meta.provider || 'feed').toUpperCase(),
        (meta.episodeCount || 0) + ' episodes'
      ];
      if (meta.updatePeriod) subParts.push('every ' + meta.updatePeriod);
      if (sf.finished_at) {
        var fin = new Date(sf.finished_at);
        if (!isNaN(fin.getTime())) {
          subParts.push('last ' + fin.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        }
      }
      info.appendChild(dom('div', 'feed-strip-sub', subParts.join(' • ')));
      left.appendChild(info);
      main.appendChild(left);

      var prog = dom('progress', 'gantry-progress');
      prog.max = 100;
      prog.value = progressForFeed(sf.state, failedCount);
      main.appendChild(prog);

      var acts = dom('div', 'row-actions');
      if (isScout && state.scoutReachable) {
        var scBtn = dom('button', 'btn btn-secondary btn-xs', '✦ Scout');
        scBtn.type = 'button';
        scBtn.addEventListener('click', function () { setRoute('scout', true); });
        acts.appendChild(scBtn);
      } else {
        var epBtn = dom('button', 'btn btn-secondary btn-xs', 'Episodes →');
        epBtn.type = 'button';
        epBtn.addEventListener('click', function () {
          state.feedFilter = fid;
          setRoute('episodes', true);
        });
        acts.appendChild(epBtn);
      }

      if (failedCount > 0) {
        var failBtn = dom('button', 'btn btn-secondary btn-xs',
          state.expandedFailed[fid] ? 'Hide Failed ▲' : 'Failed (' + failedCount + ') ▼');
        failBtn.type = 'button';
        failBtn.addEventListener('click', function () { toggleFailedDrawer(fid); });
        acts.appendChild(failBtn);
      }

      var syncBtn = dom('button', 'btn btn-accent btn-xs', sf.state === 'syncing' || sf.state === 'queued' ? 'Queued' : 'Sync now');
      syncBtn.type = 'button';
      syncBtn.disabled = sf.state === 'queued' || (sf.state === 'syncing' && sf.pending);
      syncBtn.addEventListener('click', function () {
        adminFetch('POST', '/feeds/' + encodeURIComponent(fid) + '/sync').then(function (res) {
          if (res.status === 202) {
            showToast('Queued sync for ' + (meta.title || fid));
            loadAllData();
          } else if (res.status === 429) {
            showToast((meta.title || fid) + ' was synced a moment ago or is rate-limited');
          } else {
            showToast('Sync request returned HTTP ' + res.status);
          }
        });
      });
      acts.appendChild(syncBtn);
      main.appendChild(acts);
      strip.appendChild(main);

      if (state.expandedFailed[fid]) {
        var drawer = dom('div', 'failed-drawer');
        var flist = state.failedByFeed[fid];
        var eps = (flist && flist.episodes) || [];
        if (!eps.length) {
          drawer.appendChild(dom('div', 'failed-meta', 'Loading or no active failed episodes…'));
        } else {
          eps.forEach(function (fe) {
            var item = dom('div', 'failed-item');
            var leftCopy = dom('div');
            leftCopy.appendChild(dom('strong', '', fe.title || fe.id));
            var stateDetail = 'Attempts: ' + fe.retries + ' • State: ' + fe.state;
            if (fe.next_attempt_at) {
              var na = new Date(fe.next_attempt_at);
              if (!isNaN(na.getTime())) stateDetail += ' (next ' + formatShortDate(na) + ')';
            }
            leftCopy.appendChild(dom('div', 'failed-meta', stateDetail));
            item.appendChild(leftCopy);

            var retryBtn = dom('button', 'btn btn-accent btn-xs', '↻ Retry Immediately');
            retryBtn.type = 'button';
            retryBtn.addEventListener('click', function () {
              adminFetch('POST', '/feeds/' + encodeURIComponent(fid) + '/episodes/' + encodeURIComponent(fe.id) + '/retry')
                .then(function (res) {
                  if (res.status === 202) {
                    showToast('Reset backoff & queued retry');
                    delete state.expandedFailed[fid];
                    loadAllData();
                  } else {
                    showToast('Retry returned HTTP ' + res.status);
                  }
                });
            });
            item.appendChild(retryBtn);
            drawer.appendChild(item);
          });
        }
        strip.appendChild(drawer);
      }

      listEl.appendChild(strip);
    });

    renderHeatmapSvg();
  }

  function renderHeatmapSvg() {
    var svg = document.getElementById('heatmapSvg');
    svg.replaceChildren();

    var weeks = 12;
    var totalDays = weeks * 7;
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    // Align end column so today sits in its weekday row (Mon=0..Sun=6)
    var todayDow = (today.getDay() + 6) % 7;
    var endSunday = new Date(today.getTime() + (6 - todayDow) * 86400000);
    var startMonday = new Date(endSunday.getTime() - (totalDays - 1) * 86400000);

    var countsByKey = {};
    var windowTotal = 0;
    state.episodes.forEach(function (ep) {
      if (ep.pubDate.getTime() <= 0) return;
      var d = new Date(ep.pubDate.getFullYear(), ep.pubDate.getMonth(), ep.pubDate.getDate());
      if (d >= startMonday && d <= endSunday) {
        var key = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
        countsByKey[key] = (countsByKey[key] || 0) + 1;
        windowTotal++;
      }
    });

    document.getElementById('heatmapTotal').textContent = windowTotal + ' dispatches';

    var dayNames = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    for (var r = 0; r < 7; r++) {
      var lbl = svgEl('text', { x: 2, y: 14 + r * 17, class: 'hm-label' });
      lbl.textContent = dayNames[r];
      svg.appendChild(lbl);
    }

    for (var w = 0; w < weeks; w++) {
      for (var dIdx = 0; dIdx < 7; dIdx++) {
        var cellDate = new Date(startMonday.getTime() + (w * 7 + dIdx) * 86400000);
        var k = cellDate.getFullYear() + '-' + (cellDate.getMonth() + 1) + '-' + cellDate.getDate();
        var c = countsByKey[k] || 0;
        var lv = c === 0 ? 0 : (c === 1 ? 1 : (c === 2 ? 2 : (c <= 4 ? 3 : 4)));
        var rect = svgEl('rect', {
          x: 18 + w * 19,
          y: 4 + dIdx * 17,
          width: 15,
          height: 13,
          rx: 3,
          class: 'hm-' + lv
        });
        var t = svgEl('title');
        t.textContent = cellDate.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ': ' + c + ' episode(s)';
        rect.appendChild(t);
        svg.appendChild(rect);
      }
    }

    if (state.scoutReachable && state.scoutStatus) {
      document.getElementById('adminInsightText').textContent =
        'Ollama Shield deflected ' + state.scoutStatus.counts.filtered + ' spam/clip uploads while keeping +' +
        state.scoutStatus.counts.added + ' verified long-form interviews.';
    }
  }

  // --- Persistent Media Player ---

  function playOrToggleEpisode(ep) {
    if (!ep || !ep.enclosureUrl) return;
    var media = document.getElementById('mediaElement');

    if (state.nowPlaying && state.nowPlaying.key === ep.key) {
      if (media.paused) media.play();
      else media.pause();
      return;
    }

    document.getElementById('playerDeck').hidden = false;
    state.nowPlaying = ep;
    media.src = ep.enclosureUrl;
    media.playbackRate = SPEEDS[state.speedIdx];

    var savedPos = parseFloat(sessionStorage.getItem(RESUME_PREFIX + ep.key) || '0');
    if (savedPos > 5) {
      media.addEventListener('loadedmetadata', function restoreOnce() {
        media.removeEventListener('loadedmetadata', restoreOnce);
        if (savedPos < media.duration - 10) {
          media.currentTime = savedPos;
        }
      });
    }

    document.getElementById('playerFeedLabel').textContent = 'NOW PLAYING • ' + ep.feedTitle.toUpperCase();
    document.getElementById('playerTitleLabel').textContent = ep.title;
    document.getElementById('videoMonitorTitle').textContent = ep.title;
    document.getElementById('playerToggleBtn').disabled = false;
    document.getElementById('playerBackBtn').disabled = false;
    document.getElementById('playerFwdBtn').disabled = false;
    document.getElementById('playerScrub').disabled = false;

    var vBtn = document.getElementById('playerVideoBtn');
    vBtn.hidden = !ep.isVideo;
    if (ep.isVideo && state.videoOpen) {
      document.getElementById('videoMonitor').hidden = false;
    } else if (!ep.isVideo) {
      document.getElementById('videoMonitor').hidden = true;
    }

    var dl = document.getElementById('playerDownloadLink');
    dl.href = ep.enclosureUrl;
    dl.hidden = false;

    media.play().catch(function () {
      showToast('Playback requires user interaction or supported codec');
    });
    renderAll();
  }

  function syncPlayerChrome() {
    var media = document.getElementById('mediaElement');
    var playing = state.nowPlaying && !media.paused && !media.ended;
    document.getElementById('playerToggleBtn').textContent = playing ? '❚❚' : '▶';
    document.getElementById('playerEq').classList.toggle('is-active', !!playing);
    if (state.route === 'episodes') {
      renderEpisodesView();
    }
  }

  // --- Master Render ---

  function renderAll() {

    renderHeaderAndHero();

    document.getElementById('view-episodes').hidden = state.route !== 'episodes';
    document.getElementById('view-scout').hidden = state.route !== 'scout';
    document.getElementById('view-admin').hidden = state.route !== 'admin';

    if (state.route === 'episodes') renderEpisodesView();
    else if (state.route === 'scout') renderScoutView();
    else if (state.route === 'admin') renderAdminView();
  }

  // --- Event Wiring ---

  function bindEvents() {
    document.querySelectorAll('.nav-item[data-route]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setRoute(btn.getAttribute('data-route'), true);
      });
    });

    window.addEventListener('popstate', function () {
      state.route = detectInitialRoute();
      renderAll();
    });

    var searchInput = document.getElementById('globalSearch');
    drawWave();
    var toggle = document.getElementById('searchToggle');
    function showSearch(open) {
      searchInput.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (open) searchInput.focus();
      else {
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input'));
        toggle.focus();
      }
    }
    toggle.addEventListener('click', function () { showSearch(searchInput.hidden); });
    searchInput.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') showSearch(false);
    });
    searchInput.addEventListener('input', function () {
      state.searchQuery = searchInput.value.trim();
      if (state.route === 'episodes') renderEpisodesView();
      else if (state.route === 'scout') renderScoutView();
      else renderAdminView();
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === '/' && document.activeElement !== searchInput &&
          !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
        ev.preventDefault();
        showSearch(true);
      }
    });

    document.getElementById('refreshAllBtn').addEventListener('click', function () {
      showToast('Refreshing pipeline…');
      loadAllData();
    });

    document.getElementById('scanAndSyncBtn').addEventListener('click', function () {
      var tasks = [];
      if (state.scoutReachable) tasks.push(scoutFetch('POST', '/scan'));
      if (state.adminReachable) tasks.push(adminFetch('POST', '/sync'));
      Promise.all(tasks).then(function () {
        showToast('Triggered scan & feed sync');
        loadAllData();
      });
    });

    document.getElementById('feedSelect').addEventListener('change', function (event) {
      state.feedFilter = event.target.value;
      renderEpisodesView();
    });
    document.getElementById('order').addEventListener('click', function () {
      state.oldestFirst = !state.oldestFirst;
      renderEpisodesView();
    });

    // Format chips
    document.querySelectorAll('#episodeFormatChips .chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.formatFilter = btn.getAttribute('data-format');
        renderEpisodesView();
      });
    });

    // Scout sub-tabs & forms
    document.querySelectorAll('#scoutSubTabs .chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.scoutTab = btn.getAttribute('data-scout-tab');
        renderScoutView();
      });
    });

    document.getElementById('scoutScanNowBtn').addEventListener('click', function () {
      scoutFetch('POST', '/scan').then(function (r) {
        if (r.status === 202 || r.status === 200) {
          showToast('Started YouTube scan in background');
          loadAllData();
        }
      });
    });

    document.getElementById('addPersonForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var name = document.getElementById('personName').value.trim();
      var query = document.getElementById('personQuery').value.trim();
      var minMins = parseInt(document.getElementById('personMinMins').value, 10) || 20;
      var maxAge = parseInt(document.getElementById('personMaxAge').value, 10) || 14;
      if (!name) return;
      scoutFetch('POST', '/people', {
        name: name,
        query: query || null,
        min_duration_sec: minMins * 60,
        max_age_days: maxAge
      }).then(function (res) {
        if (res.status === 200) {
          ev.target.reset();
          showToast('Watching ' + name);
          loadAllData();
        } else {
          showToast((res.body && res.body.detail) || 'Could not add guest');
        }
      });
    });

    document.getElementById('scoutSettingsForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      scoutFetch('PUT', '/settings', {
        ollama_enabled: document.getElementById('ollamaEnabled').checked,
        ollama_model: document.getElementById('ollamaModel').value,
        fallback_min_subscribers: parseInt(document.getElementById('fallbackMinSubs').value, 10) || 0,
        scan_interval_minutes: parseInt(document.getElementById('scanIntervalMins').value, 10) || 360,
        clip_dedupe_days: Math.max(0, parseInt(document.getElementById('clipDedupeDays').value, 10) || 0)
      }).then(function (res) {
        if (res.status === 200) {
          showToast('Saved Ollama Shield settings');
          loadAllData();
        }
      });
    });

    // Admin buttons
    document.getElementById('adminSyncAllBtn').addEventListener('click', function () {
      adminFetch('POST', '/sync').then(function (res) {
        if (res.status === 202) {
          showToast('Queued sync for all feeds');
          loadAllData();
        } else {
          showToast('Sync-all returned HTTP ' + res.status);
        }
      });
    });

    document.getElementById('adminReloadBtn').addEventListener('click', function () {
      adminFetch('POST', '/reload').then(function (res) {
        showToast(res.status === 200 ? 'Reloaded config.toml' : 'Reload returned HTTP ' + res.status);
        loadAllData();
      });
    });

    // Optional localhost token drawer
    document.getElementById('unlockBtn').addEventListener('click', function () {
      document.getElementById('tokenDrawer').hidden = !document.getElementById('tokenDrawer').hidden;
    });
    document.getElementById('tokenCloseBtn').addEventListener('click', function () {
      document.getElementById('tokenDrawer').hidden = true;
    });
    document.getElementById('tokenForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var val = document.getElementById('tokenInput').value.trim();
      sessionStorage.setItem(TOKEN_KEY, val);
      document.getElementById('tokenInput').value = '';
      document.getElementById('tokenDrawer').hidden = true;
      loadAllData();
    });

    // Media Player Controls
    var media = document.getElementById('mediaElement');
    var scrub = document.getElementById('playerScrub');

    document.getElementById('playerToggleBtn').addEventListener('click', function () {
      if (!state.nowPlaying) return;
      if (media.paused) media.play();
      else media.pause();
    });

    document.getElementById('playerBackBtn').addEventListener('click', function () {
      media.currentTime = Math.max(0, (media.currentTime || 0) - 15);
    });
    document.getElementById('playerFwdBtn').addEventListener('click', function () {
      if (media.duration) {
        media.currentTime = Math.min(media.duration, (media.currentTime || 0) + 30);
      }
    });

    document.getElementById('playerSpeedBtn').addEventListener('click', function () {
      state.speedIdx = (state.speedIdx + 1) % SPEEDS.length;
      var spd = SPEEDS[state.speedIdx];
      media.playbackRate = spd;
      document.getElementById('playerSpeedBtn').textContent = spd.toFixed(spd % 1 === 0 ? 1 : 2).replace(/0$/, '') + 'x';
    });

    document.getElementById('playerVideoBtn').addEventListener('click', function () {
      state.videoOpen = !state.videoOpen;
      document.getElementById('videoMonitor').hidden = !state.videoOpen;
    });
    document.getElementById('closeVideoBtn').addEventListener('click', function () {
      state.videoOpen = false;
      document.getElementById('videoMonitor').hidden = true;
    });

    scrub.addEventListener('input', function () {
      if (media.duration) {
        media.currentTime = (parseInt(scrub.value, 10) / 1000) * media.duration;
      }
    });

    media.addEventListener('play', syncPlayerChrome);
    media.addEventListener('pause', syncPlayerChrome);
    media.addEventListener('ended', syncPlayerChrome);
    media.addEventListener('timeupdate', function () {
      document.getElementById('playerCurrentTime').textContent = formatDurationSeconds(media.currentTime || 0);
      if (media.duration && !isNaN(media.duration)) {
        document.getElementById('playerTotalTime').textContent = formatDurationSeconds(media.duration);
        scrub.value = String(Math.round((media.currentTime / media.duration) * 1000));
        if (state.nowPlaying && Math.floor(media.currentTime) % 5 === 0) {
          sessionStorage.setItem(RESUME_PREFIX + state.nowPlaying.key, String(Math.floor(media.currentTime)));
        }
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    bindEvents();
    renderAll();
    loadAllData();
  });
})();
