/// <reference types="cypress" />

describe('Managing proxy hosts', () => {
	const domain = 'ui-proxy.example.com';
	const certName = 'UI Certificate';
	let token;

	const row = () => cy.contains('tbody tr', domain);

	const rowAction = (action) => {
		row().find('button.dropdown-toggle').click();
		row().contains('.dropdown-item', action).click();
	};

	const isExampleSite = (res) => res.status === 200 && res.body.startsWith('host=');

	const removeLeftovers = () => {
		for (const [path, matches] of [
			['/api/nginx/proxy-hosts', (host) => host.domain_names.includes(domain)],
			['/api/nginx/certificates', (cert) => cert.nice_name === certName],
		]) {
			cy.task('backendApiGet', { token, path }).then((rows) => {
				for (const { id } of rows.filter(matches)) {
					cy.task('backendApiDelete', { token, path: `${path}/${id}` });
				}
			});
		}
	};

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;
			// So that there is always more than one row
			cy.createProxyHost(token, { domain_names: ['ui-other.example.com'] });
		});
	});

	after(() => {
		removeLeftovers();
		cy.task('backendApiGet', { token, path: '/api/nginx/proxy-hosts?query=ui-other' }).then(([host]) => {
			cy.task('backendApiDelete', { token, path: `/api/nginx/proxy-hosts/${host.id}` });
		});
	});

	beforeEach(() => {
		cy.visitAs('/nginx/proxy');
		cy.contains('tbody tr', 'ui-other.example.com');
	});

	it('Adds a host', () => {
		cy.contains('button', 'Add Proxy Host').click();
		cy.get('.modal').within(() => {
			cy.get('#domainNames input').first().type(`${domain}{enter}`);
			cy.get('#forwardHost').type('examplesite');
			cy.get('#forwardPort').clear().type('80');
			cy.contains('button', 'Save').click();
		});
		cy.get('.modal').should('not.exist');
		row().should('contain', 'http://examplesite:80').and('contain', 'Online');
		cy.waitForResponse(`http://${domain}/echo-headers`, isExampleSite);
	});

	it('Finds a host', () => {
		cy.get('#advanced-table-search').type('UI-PROXY');
		row().should('be.visible');
		cy.contains('tbody tr', 'ui-other.example.com').should('not.exist');
		cy.get('#advanced-table-search').clear().type('nothing like this');
		cy.contains('No results found');
	});

	it('Edits a host', () => {
		rowAction('Edit');
		cy.get('.modal').within(() => {
			cy.get('#forwardPort').should('have.value', '80').clear().type('8080');
			cy.contains('button', 'Save').click();
		});
		cy.get('.modal').should('not.exist');
		row().should('contain', 'http://examplesite:8080');
	});

	it('Disables and enables a host', () => {
		rowAction('Disable');
		row().should('contain', 'Offline');
		rowAction('Enable');
		row().should('contain', 'Online');
	});

	it('Adds a custom certificate', () => {
		cy.createCustomCerts({ domain, certFile: 'ui.pem', keyFile: 'ui-key.pem' });
		cy.visitAs('/certificates');
		cy.contains('button', 'Add Certificate').click();
		cy.contains('.dropdown-item', 'Custom Certificate').filter(':visible').click();
		cy.get('.modal').within(() => {
			cy.get('#niceName').type(certName);
			cy.get('#certificateKey').selectFile('cypress/fixtures/ui-key.pem');
			cy.get('#certificate').selectFile('cypress/fixtures/ui.pem');
			cy.contains('button', 'Save').click();
		});
		cy.get('.modal').should('not.exist');
		cy.contains('tbody tr', certName);
	});

	it('Uses the certificate on a host', () => {
		rowAction('Edit');
		cy.get('.modal').within(() => {
			cy.get('#forwardPort').clear().type('80');
			cy.get('a[href="#tab-ssl"]').click();
			cy.get('#tab-ssl .react-select__control').click();
			cy.contains('.react-select__option', certName).click();
			cy.contains('label', 'Force SSL').find('input').check({ force: true });
			cy.contains('button', 'Save').click();
		});
		cy.get('.modal').should('not.exist');
		cy.waitForResponse(`https://${domain}/echo-headers`, isExampleSite);
		cy.waitForResponse(`http://${domain}/echo-headers`, 301);
	});

	it('Asks before deleting a host', () => {
		rowAction('Delete');
		cy.get('.modal').should('contain', domain).contains('button', 'Cancel').click();
		cy.get('.modal').should('not.exist');
		row();

		rowAction('Delete');
		cy.get('.modal').contains('button', 'Delete').click();
		cy.get('.modal').should('not.exist');
		cy.contains('tbody tr', domain).should('not.exist');
	});
});
