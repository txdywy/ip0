// The Google tag can read the browser URL directly, so skip URLs with user-supplied parameters.
// The referrer is reduced to its origin below, so its query string never reaches Analytics.
const productionHome = "https://ip0.hackx64.eu.org/";

function loadAnalytics() {
  if (location.href !== productionHome) return;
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
    page_referrer: referrer?.origin ?? "",
  });

  const tag = document.createElement("script");
  tag.async = true;
  tag.src = "https://www.googletagmanager.com/gtag/js?id=" + measurementId;
  document.head.append(tag);
}

if (location.href === productionHome) {
  document.addEventListener("ip0:measurements-done", loadAnalytics, { once: true });
}
