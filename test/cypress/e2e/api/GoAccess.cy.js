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
	let ticket;
	let userTicket;

	// The admin UI opens a report with a ticket from the API in the npm_goaccess cookie
	const openReport = (cookie, path = '') => cy.request({
		url:              `/goaccess/${hostId}/${path}`,
		headers:          cookie ? { Cookie: `npm_goaccess=${cookie}` } : {},
		failOnStatusCode: false,
	});

	const refused = (cookie) => {
		openReport(cookie).its('status').should('equal', 403);
		openReport(cookie, 'ws').its('status').should('equal', 403);
	};

	const share = (hostIds) => cy.task('backendApiPut', {
		token: token,
		path:  `/api/users/${userId}/permissions`,
		data:  { visibility: 'user', proxy_hosts: 'view', meta: { proxy_host_ids: hostIds } },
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

	it('Hand out a ticket for the reports', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/goaccess',
		}).then((data) => {
			cy.validateSwaggerSchema('post', 200, '/goaccess', data);
			expect(data.token).to.be.a('string').and.not.equal(token);
			ticket = data.token;
		});
		cy.task('backendApiPost', {
			token: userToken,
			path:  '/api/goaccess',
		}).then((data) => {
			userTicket = data.token;
		});
	});

	it('Refuse a request without a ticket', () => {
		refused();
	});

	it('Refuse a broken ticket', () => {
		refused('not-a-token');
	});

	// A cookie goes to every port of the hostname, so the session token must not work as one
	it('Refuse a session token in place of a ticket', () => {
		refused(token);
	});

	it('Take a ticket nowhere else in the API', () => {
		for (const path of ['/api/nginx/proxy-hosts', `/api/nginx/proxy-hosts/${hostId}`, '/api/users/me', '/api/tokens']) {
			cy.task('backendApiGet', {
				token:         ticket,
				path:          path,
				returnOnError: true,
			}).then((data) => {
				expect(data, path).to.have.property('error');
				expect(data, path).to.not.have.property('token');
			});
		}
		// Not even for another ticket
		cy.task('backendApiPost', {
			token:         ticket,
			path:          '/api/goaccess',
			returnOnError: true,
		}).then((data) => {
			expect(data).to.have.property('error');
		});
	});

	it('Let an admin through', () => {
		openReport(ticket).then((res) => {
			expect(res.status).to.equal(200);
			expect(res.body).to.contain('goaccess-pending');
		});
	});

	it('Refuse a user who cannot see the host', () => {
		refused(userTicket);
	});

	// The same ticket all along: what its user can see is checked on every request
	it('Let a user through once the host is shared with them', () => {
		share([hostId]);
		openReport(userTicket).then((res) => {
			expect(res.status).to.equal(200);
			expect(res.body).to.contain('goaccess-pending');
		});
	});

	it('Refuse the user again once the host is no longer shared', () => {
		share([]);
		refused(userTicket);
	});

	it('Refuse the ticket of a disabled user', () => {
		share([hostId]);
		openReport(userTicket).its('status').should('equal', 200);
		cy.task('backendApiPut', {
			token: token,
			path:  `/api/users/${userId}`,
			data:  { is_disabled: true },
		});
		refused(userTicket);
	});
});
