// The Google tag can read the browser URL directly, so skip URLs with user-supplied parameters.
// The referrer is reduced to its origin below, so its query string never reaches Analytics.
const productionHome = "https://ip0.hackx64.eu.org/";
const analyticsWaitMs = 2200;

function loadAnalytics() {
  if (location.href !== productionHome || window.ip0Legacy) return;
  const referrer = document.referrer ? new URL(document.referrer) : null;
  const measurementId = "G-5NS52YJZNP";
  const dataLayer = window.dataLayer = window.dataLayer || [];

  function gtag() {
    dataLayer.push(arguments);
  }

  gtag("js", new Date());
  gtag("config", measurementId, {
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    page_location: productionHome,
    page_referrer: referrer?.origin ?? "",
  });

  const tag = document.createElement("script");
  tag.async = true;
  tag.src = "https://www.googletagmanager.com/gtag/js?id=" + measurementId;
  document.head.append(tag);
}

if (location.href === productionHome && !window.ip0Legacy) {
  // Prefer waiting until network diagnostics finish, but a slow probe must
  // not hold the normal homepage pageview indefinitely.
  function startAnalytics() {
    clearTimeout(deadline);
    document.removeEventListener("ip0:measurements-done", startAnalytics);
    loadAnalytics();
  }

  const deadline = setTimeout(startAnalytics, analyticsWaitMs);
  if (window.ip0MeasurementsDone) startAnalytics();
  else document.addEventListener("ip0:measurements-done", startAnalytics, { once: true });
}
