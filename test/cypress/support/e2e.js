import "./commands.mjs";

import { register as registerCypressGrep } from "@cypress/grep";

registerCypressGrep();

Cypress.on("uncaught:exception", (/*err, runnable*/) => {
	// returning false here prevents Cypress from
	// failing the test. UI specs should fail when the
	// app throws, so they get the default behaviour.
	if (!Cypress.spec.relative.includes("/ui/")) {
		return false;
	}
});
