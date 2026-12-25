(function () {
  if (window.__bililoader_feedFilter) return;
  window.__bililoader_feedFilter = true;

  var FEED_API = 'top/feed/rcmd';
  var origFetch = window.fetch;

  window.fetch = function (url) {
    var result = origFetch.apply(this, arguments);
    if (typeof url !== 'string' || url.indexOf(FEED_API) < 0) return result;

    const { get } = ctx.config;
    var hasAnyFilter = get("filter-ad") || get("filter-rocket-ad") ||
      get("filter-title")?.length ||
      get("filter-reason")?.length ||
      get("filter-uid")?.length ||
      get("filter-upname")?.length;

    if (!hasAnyFilter) return result;

    return result.then(function (resp) {
      var clone = resp.clone();
      return clone.json().then(function (data) {
        if (data.data && data.data.item) {
          data.data.item = data.data.item.filter(function (item) {
            if (item.goto === 'ad' && item.business_info) {
              var isPromotedVideo = !!(item.business_info.archive && item.business_info.archive.aid);
              if (isPromotedVideo && get("filter-rocket-ad")) return false;
              if (!isPromotedVideo && get("filter-ad")) return false;
            }
            if (item.goto !== 'ad') {
              if (matchList(item.title, get("filter-title"), get("filter-title-regex"))) return false;
              if (matchList(item.rcmd_reason && item.rcmd_reason.content, get("filter-reason"), get("filter-reason-regex"))) return false;
              if (get("filter-uid")?.length && item.owner && get("filter-uid").indexOf(String(item.owner.mid)) >= 0) return false;
              if (matchList(item.owner && item.owner.name, get("filter-upname"), get("filter-upname-regex"))) return false;
            }
            return true;
          });
        }
        return new Response(JSON.stringify(data), {
          status: resp.status,
          statusText: resp.statusText,
          headers: resp.headers,
        });
      }).catch(function () { return resp; });
    });
  };

  var regexCache = {};

  function getRegex(pattern) {
    if (!regexCache[pattern]) {
      try { regexCache[pattern] = new RegExp(pattern, 'i'); } catch (e) { regexCache[pattern] = null; }
    }
    return regexCache[pattern];
  }

  function matchList(text, list, useRegex) {
    if (!text || !list || list.length === 0) return false;
    for (var i = 0; i < list.length; i++) {
      if (useRegex) {
        var re = getRegex(list[i]);
        if (re && re.test(text)) return true;
      } else {
        if (text.indexOf(list[i]) >= 0) return true;
      }
    }
    return false;
  }
})();
