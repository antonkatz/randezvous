// The site root is the MMMM landing page. Keep the canonical game URL and
// preserve query parameters such as ?seed=off and ?debug across the redirect.
window.location.replace(`/mmmm/${window.location.search}${window.location.hash}`);
