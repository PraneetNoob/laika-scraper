# Facebook module: disabled, not implemented

Facebook restricts automated collection without permission. Accounts can be restricted or banned. Private groups contain personal information, and collection may break group rules and platform terms. Platform changes can break collectors without notice.

`FACEBOOK_MODULE_ENABLED=false` is the shipped configuration. Setting it to true does not activate a scraper: there is deliberately no collector here because the owner has not approved one. The core has no dependency on this directory.

Use Share to Laika for links or text a person chooses to submit. Other possible integrations require permission and development: an administered Page through the official API, an admin-approved forwarding bridge, or eligible Meta Content Library access. No automatic login, private-group collection, HTML parsing, CAPTCHA solving, proxy evasion, or account creation is included.
