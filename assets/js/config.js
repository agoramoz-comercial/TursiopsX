/*
 * TursiopsX — runtime configuration.
 * Edit this file at deploy time. No secrets belong here: it is public.
 *
 * endpoint            POST target for applications (CRM / form backend). JSON body.
 *                     Leave empty to run in DEMO MODE: submissions are kept in the
 *                     visitor's localStorage outbox only and never leave the browser.
 * analyticsEndpoint   Optional beacon target for CTA / funnel events. Events are always
 *                     pushed to window.dataLayer as well.
 * contactEmail        Public contact address used by "Contact" and "Refer an organisation".
 * formVersion         Recorded with every consent so consent text can be traced to a version.
 */
window.TX_CONFIG = {
  endpoint: "",
  analyticsEndpoint: "",
  contactEmail: "hello@tursiopsx.com",
  formVersion: "WL-2026.11-v1",
  // Internal list price (MZN per employee / month) by contract tier, used ONLY for the CRM MRR/ARR estimate
  // of the discovery form. Leave 0 until pricing is decided: the estimate is then sent as null.
  pricing: { Starter: 0, Professional: 0, Enterprise: 0, Government: 0 }
};
