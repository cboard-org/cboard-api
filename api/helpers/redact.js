const REDACTED = '[REDACTED]';

// Removes activation tokens and OAuth credentials from a URL (or any text containing one) before it is logged.
function redactUrl(url) {
  return String(url)
    .replace(/(\/user\/activate\/)[^/?#\s]+/gi, `$1${REDACTED}`)
    .replace(
      /([?&#](?:id_token|access_token|refresh_token|token|code)=)[^&#\s]+/gi,
      `$1${REDACTED}`
    );
}

// Application Insights processor. Request URLs are also copied to the telemetry name and tags.
function redactTelemetry(envelope) {
  const { data = {}, tags = {} } = envelope;
  [data.baseData || {}, tags].forEach(target => {
    Object.keys(target).forEach(key => {
      if (typeof target[key] === 'string') target[key] = redactUrl(target[key]);
    });
  });
  return true;
}

module.exports = {
  redactUrl,
  redactTelemetry
};
