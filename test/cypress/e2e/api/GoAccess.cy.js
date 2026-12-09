/// <reference types="cypress" />

// GoAccess itself runs in its own container, which CI doesn't start. So a request that gets
// past the access check gets the page that says the report is being prepared, instead of a 403.
describe('GoAccess reports', () => {
	const nonAdmin = {
		email:  'goaccess@example.com',
		secret: 'changeme',
	};

	let token;
	let userId;
	let userToken;
	let hostId;

	// The admin UI opens a report with the session token in the npm_goaccess cookie
	const openReport = (cookie, path = '') => cy.request({
		url:              `/goaccess/${hostId}/${path}`,
		headers:          cookie ? { Cookie: `npm_goaccess=${cookie}` } : {},
		failOnStatusCode: false,
	});

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;

			cy.task('backendApiPost', {
				token: token,
				path:  '/api/nginx/proxy-hosts',
				data:  {
					domain_names:   ['goaccess.example.com'],
					forward_scheme: 'http',
					forward_host:   '1.1.1.1',
					forward_port:   80,
					access_list_id: '0',
					certificate_id: 0,
					meta:           { goaccess: true },
					advanced_config: '',
					locations:       [],
					block_exploits:  false,
					caching_enabled: false,
					allow_websocket_upgrade: false,
					http2_support:   false,
					hsts_enabled:    false,
					hsts_subdomains: false,
					ssl_forced:      false,
				},
			}).then((host) => {
				cy.validateSwaggerSchema('post', 201, '/nginx/proxy-hosts', host);
				hostId = host.id;

				cy.task('backendApiPost', {
					token: token,
					path:  '/api/users',
					data:  {
						name:     'GoAccess Viewer',
						nickname: 'Viewer',
						email:    nonAdmin.email,
						roles:    [],
						auth:     { type: 'password', secret: nonAdmin.secret },
					},
				}).then((user) => {
					userId = user.id;
					cy.task('backendApiPut', {
						token: token,
						path:  `/api/users/${userId}/permissions`,
						data:  { visibility: 'user', proxy_hosts: 'view' },
					});
					cy.getToken(null, { identity: nonAdmin.email, secret: nonAdmin.secret }).then((tok2) => {
						userToken = tok2;
					});
				});
			});
		});
	});

	it('Are switched on in the health payload', () => {
		cy.task('backendApiGet', {
			path: '/api/',
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/', data);
			expect(data.goaccess).to.equal(true);
		});
	});

	it('Keep the option of a proxy host', () => {
		cy.task('backendApiGet', {
			token: token,
			path:  `/api/nginx/proxy-hosts/${hostId}`,
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/proxy-hosts/{hostID}', data);
			expect(data.meta.goaccess).to.equal(true);
		});

		cy.task('backendApiPut', {
			token: token,
			path:  `/api/nginx/proxy-hosts/${hostId}`,
			data:  { meta: { goaccess: false } },
		}).then((data) => {
			cy.validateSwaggerSchema('put', 200, '/nginx/proxy-hosts/{hostID}', data);
			expect(data.meta.goaccess).to.equal(false);
		});

		cy.task('backendApiPut', {
			token: token,
			path:  `/api/nginx/proxy-hosts/${hostId}`,
			data:  { meta: { goaccess: true } },
		}).then((data) => {
			expect(data.meta.goaccess).to.equal(true);
		});
	});

	it('Refuse a request without a session', () => {
		openReport().its('status').should('equal', 403);
		openReport(null, 'ws').its('status').should('equal', 403);
	});

	it('Refuse a broken session', () => {
		openReport('not-a-token').its('status').should('equal', 403);
		openReport('not-a-token', 'ws').its('status').should('equal', 403);
	});

	it('Let an admin through', () => {
		openReport(token).then((res) => {
			expect(res.status).to.equal(200);
			expect(res.body).to.contain('goaccess-pending');
		});
	});

	it('Refuse a user who cannot see the host', () => {
		openReport(userToken).its('status').should('equal', 403);
		openReport(userToken, 'ws').its('status').should('equal', 403);
	});

	it('Let a user through once the host is shared with them', () => {
		cy.task('backendApiPut', {
			token: token,
			path:  `/api/users/${userId}/permissions`,
			data:  { visibility: 'user', proxy_hosts: 'view', meta: { proxy_host_ids: [hostId] } },
		});
		openReport(userToken).then((res) => {
			expect(res.status).to.equal(200);
			expect(res.body).to.contain('goaccess-pending');
		});
	});
});
