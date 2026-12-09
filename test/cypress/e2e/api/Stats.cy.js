/// <reference types="cypress" />

// GoAccess itself runs in its own container, which CI doesn't start. So a request that gets
// past the access check gets the page that says the report is being prepared, instead of a 403.
describe('Traffic stats', () => {
	const nonAdmin = {
		email:  'stats@example.com',
		secret: 'changeme',
	};

	let token;
	let userId;
	let userToken;
	let hostId;
	let ticket;
	let userTicket;

	// The admin UI opens a report with a ticket from the API in the npm_stats cookie
	// A report is that of a proxy host, by its id, or one over several logs, by its name
	// Its live updates are a WebSocket, which a browser opens with the Origin of the page
	const openReport = (cookie, path = '', report = hostId, origin = Cypress.config('baseUrl')) => cy.request({
		url:              `/stats/${report}/${path}`,
		headers:          {
			...(cookie ? { Cookie: `npm_stats=${cookie}` } : {}),
			...(path === 'ws' && origin ? { Origin: origin } : {}),
		},
		failOnStatusCode: false,
	});

	const refused = (cookie, report = hostId) => {
		openReport(cookie, '', report).its('status').should('equal', 403);
		openReport(cookie, 'ws', report).its('status').should('equal', 403);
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
					domain_names:   ['stats.example.com'],
					forward_scheme: 'http',
					forward_host:   '1.1.1.1',
					forward_port:   80,
					access_list_id: '0',
					certificate_id: 0,
					meta:           { stats: true },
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
						name:     'Stats Viewer',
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
			expect(data.stats).to.equal(true);
		});
	});

	it('Keep the option of a proxy host', () => {
		cy.task('backendApiGet', {
			token: token,
			path:  `/api/nginx/proxy-hosts/${hostId}`,
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/proxy-hosts/{hostID}', data);
			expect(data.meta.stats).to.equal(true);
		});

		cy.task('backendApiPut', {
			token: token,
			path:  `/api/nginx/proxy-hosts/${hostId}`,
			data:  { meta: { stats: false } },
		}).then((data) => {
			cy.validateSwaggerSchema('put', 200, '/nginx/proxy-hosts/{hostID}', data);
			expect(data.meta.stats).to.equal(false);
		});

		cy.task('backendApiPut', {
			token: token,
			path:  `/api/nginx/proxy-hosts/${hostId}`,
			data:  { meta: { stats: true } },
		}).then((data) => {
			expect(data.meta.stats).to.equal(true);
		});
	});

	it('Hand out a ticket for the reports', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/stats',
		}).then((data) => {
			cy.validateSwaggerSchema('post', 200, '/stats', data);
			expect(data.token).to.be.a('string').and.not.equal(token);
			ticket = data.token;
		});
		cy.task('backendApiPost', {
			token: userToken,
			path:  '/api/stats',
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
			path:          '/api/stats',
			returnOnError: true,
		}).then((data) => {
			expect(data).to.have.property('error');
		});
	});

	it('Let an admin through', () => {
		openReport(ticket).then((res) => {
			expect(res.status).to.equal(200);
			expect(res.body).to.contain('stats-pending');
		});
	});

	// A page of another origin on the same site gets the cookie sent along by the browser
	it('Keep the live updates to the pages of the admin UI', () => {
		const admin = new URL(Cypress.config('baseUrl'));
		// No GoAccess container in CI: past the checks there is nothing to connect to
		openReport(ticket, 'ws').its('status').should('equal', 502);
		for (const origin of [
			`http://${admin.hostname}:8080`,
			`http://${admin.hostname}`,
			`http://app.${admin.host}`,
			`http://${admin.host}.example.com`,
			`http://example.com/${admin.host}`,
			'https://example.com',
			'null',
			'',
		]) {
			cy.request({
				url:              `/stats/${hostId}/ws`,
				headers:          { Cookie: `npm_stats=${ticket}`, ...(origin ? { Origin: origin } : {}) },
				failOnStatusCode: false,
			}).then((res) => {
				expect(res.status, `Origin "${origin}"`).to.equal(403);
			});
		}
		// Behind a proxy that changes the Host, the proxy says which host the browser asked for
		cy.request({
			url:              `/stats/${hostId}/ws`,
			headers:          { Cookie: `npm_stats=${ticket}`, Origin: 'https://npm.example.com', 'X-Forwarded-Host': 'npm.example.com' },
			failOnStatusCode: false,
		}).its('status').should('equal', 502);
		cy.request({
			url:              `/stats/${hostId}/ws`,
			headers:          { Cookie: `npm_stats=${ticket}`, Origin: 'https://app.example.com', 'X-Forwarded-Host': 'npm.example.com' },
			failOnStatusCode: false,
		}).its('status').should('equal', 403);
	});

	it('Refuse a user who cannot see the host', () => {
		refused(userTicket);
	});

	// The same ticket all along: what its user can see is checked on every request
	it('Let a user through once the host is shared with them', () => {
		share([hostId]);
		openReport(userTicket).then((res) => {
			expect(res.status).to.equal(200);
			expect(res.body).to.contain('stats-pending');
		});
	});

	it('Refuse the user again once the host is no longer shared', () => {
		share([]);
		refused(userTicket);
	});

	// What is left of a report that was switched off is out of date, and nothing updates it
	it('Refuse the report of a host that has it switched off, or that is disabled', () => {
		const stats = (on) => cy.task('backendApiPut', {
			token: token,
			path:  `/api/nginx/proxy-hosts/${hostId}`,
			data:  { meta: { stats: on } },
		});
		const host = (action) => cy.task('backendApiPost', {
			token: token,
			path:  `/api/nginx/proxy-hosts/${hostId}/${action}`,
		});

		stats(false);
		refused(ticket);
		stats(true);
		openReport(ticket).its('status').should('equal', 200);

		host('disable');
		refused(ticket);
		host('enable');
		openReport(ticket).its('status').should('equal', 200);
	});

	it('List what the Stats page offers', () => {
		cy.task('backendApiGet', {
			token: token,
			path:  '/api/stats',
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/stats', data);
			expect(data.reports).to.deep.equal([]);
			expect(data.rotated).to.equal(false);
			expect(data.empty).to.deep.equal([]);
			// Nothing was requested from this host yet, so the page has no report to open for it
			expect(data.hosts.find((host) => host.id === hostId).empty).to.equal(true);
		});
	});

	it('Refuse a report over several logs that is switched off', () => {
		for (const report of ['proxy', 'redirection', 'dead', 'default', 'fallback']) {
			refused(ticket, report);
		}
	});

	it('Switch reports over several logs on', () => {
		cy.task('backendApiPut', {
			token: token,
			path:  '/api/stats',
			data:  { reports: ['fallback', 'proxy'], rotated: true },
		}).then((data) => {
			cy.validateSwaggerSchema('put', 200, '/stats', data);
			expect(data.reports).to.deep.equal(['proxy', 'fallback']);
			expect(data.rotated).to.equal(true);
			// Only a report that is switched on is said to have no log entries
			expect(['proxy', 'fallback']).to.include.members(data.empty);
		});
		for (const report of ['proxy', 'fallback']) {
			openReport(ticket, '', report).then((res) => {
				expect(res.status).to.equal(200);
				expect(res.body).to.contain('stats-pending');
			});
		}
		refused(ticket, 'dead');
	});

	// They show the traffic of every host, whoever it belongs to
	it('Keep the reports over several logs to admins', () => {
		share([hostId]);
		openReport(userTicket).its('status').should('equal', 200);
		refused(userTicket, 'proxy');
		refused(userTicket, 'fallback');

		cy.task('backendApiGet', {
			token:         userToken,
			path:          '/api/stats',
			returnOnError: true,
		}).then((data) => {
			expect(data).to.have.property('error');
		});
		cy.task('backendApiPut', {
			token:         userToken,
			path:          '/api/stats',
			data:          { reports: ['dead'] },
			returnOnError: true,
		}).then((data) => {
			expect(data).to.have.property('error');
		});
		refused(ticket, 'dead');
	});

	// GoAccess isn't running in CI, so this only checks what the API takes
	it('Build a report again on request', () => {
		const rebuild = (report, tok = token) => cy.task('backendApiPost', {
			token:         tok,
			path:          `/api/stats/${report}/rebuild`,
			returnOnError: true,
		});
		rebuild('proxy').then((data) => {
			cy.validateSwaggerSchema('post', 200, '/stats/{report}/rebuild', data);
			expect(data).to.equal(true);
		});
		rebuild(hostId).then((data) => {
			expect(data).to.equal(true);
		});
		// Only a report that is switched on, and only one that exists
		for (const report of ['dead', 'everything', -1, 0, 1.5, 999999]) {
			rebuild(report).then((data) => {
				expect(data, `${report}`).to.have.property('error');
			});
		}
		// It deletes statistics, so it is for admins, even for a host the user can see
		rebuild(hostId, userToken).then((data) => {
			expect(data).to.have.property('error');
		});
		openReport(ticket, '', 'proxy').its('status').should('equal', 200);
	});

	it('Take no report that does not exist', () => {
		for (const data of [{ reports: ['proxy', 'everything'] }, { reports: ['../../etc'] }, { reports: 'proxy' }, { hosts: [] }, {}]) {
			cy.task('backendApiPut', {
				token:         token,
				path:          '/api/stats',
				data:          data,
				returnOnError: true,
			}).then((res) => {
				expect(res, JSON.stringify(data)).to.have.property('error');
			});
		}
		cy.task('backendApiGet', {
			token: token,
			path:  '/api/stats',
		}).then((data) => {
			expect(data.reports).to.deep.equal(['proxy', 'fallback']);
		});
	});

	it('Switch a report over several logs off again', () => {
		cy.task('backendApiPut', {
			token: token,
			path:  '/api/stats',
			data:  { reports: ['fallback'] },
		}).then((data) => {
			expect(data.reports).to.deep.equal(['fallback']);
			// What was not sent stays as it was
			expect(data.rotated).to.equal(true);
		});
		refused(ticket, 'proxy');
		openReport(ticket, '', 'fallback').its('status').should('equal', 200);
	});

	it('Refuse a ticket from before a password change', () => {
		const secret = 'changeme-too';

		share([hostId]);
		openReport(userTicket).its('status').should('equal', 200);

		// The change and the ticket are both stamped in whole seconds
		cy.wait(1100);
		cy.task('backendApiPut', {
			token: token,
			path:  `/api/users/${userId}/auth`,
			data:  { type: 'password', secret: secret },
		});
		refused(userTicket);

		// A ticket from after it works
		cy.getToken(null, { identity: nonAdmin.email, secret: secret }).then((tok2) => {
			cy.task('backendApiPost', {
				token: tok2,
				path:  '/api/stats',
			}).then((data) => {
				userTicket = data.token;
				openReport(userTicket).its('status').should('equal', 200);
			});
		});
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
