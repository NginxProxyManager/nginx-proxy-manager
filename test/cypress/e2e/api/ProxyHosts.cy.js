/// <reference types="cypress" />

describe('Proxy Hosts endpoints', () => {
	let token;

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;
		});
	});

	it('Should be able to create a http host', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/proxy-hosts',
			data:  {
				domain_names:   ['test.example.com'],
				forward_scheme: 'http',
				forward_host:   '1.1.1.1',
				forward_port:   80,
				access_list_id: 0,
				certificate_id: 0,
				meta:           {
					dns_challenge: false
				},
				advanced_config:         '',
				locations:               [],
				block_exploits:          false,
				caching_enabled:         false,
				allow_websocket_upgrade: false,
				http2_support:           false,
				hsts_enabled:            false,
				hsts_subdomains:         false,
				ssl_forced:              false
			}
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/proxy-hosts', data);
			expect(data).to.have.property('id');
			expect(data.id).to.be.greaterThan(0);
			expect(data).to.have.property('enabled');
			expect(data).to.have.property("enabled", true);
			expect(data).to.have.property('meta');
			expect(typeof data.meta.nginx_online).to.be.equal('undefined');
		});
	});

	describe('Serving a host', () => {
		const domain = 'proxy-serving.example.com';
		let hostId;

		const update = (data) => cy.task('backendApiPut', {
			token: token,
			path:  `/api/nginx/proxy-hosts/${hostId}`,
			data:  data,
		});

		const isDefaultSite = (res) => res.body.includes('default site');
		const isExampleSite = (res) => res.status === 200 && res.body.startsWith('host=');

		before(() => {
			// What a domain without a host gets
			cy.setDefaultSite(token, 'html', { html: 'default site' });
			cy.createProxyHost(token, { domain_names: [domain] }).then((host) => {
				hostId = host.id;
			});
		});

		after(() => {
			cy.setDefaultSite(token, 'congratulations');
		});

		it('Should forward requests with the original host name', () => {
			cy.waitForResponse(`http://${domain}/echo-headers`, isExampleSite).then((res) => {
				expect(res.body).to.contain(`host=${domain} `);
				expect(res.body).to.contain('proto=http');
			});
		});

		it('Should be able to get and list proxy hosts', () => {
			cy.task('backendApiGet', { token, path: `/api/nginx/proxy-hosts/${hostId}` }).then((data) => {
				cy.validateSwaggerSchema('get', 200, '/nginx/proxy-hosts/{hostID}', data);
				expect(data.domain_names).to.deep.equal([domain]);
			});
			cy.task('backendApiGet', { token, path: '/api/nginx/proxy-hosts' }).then((data) => {
				cy.validateSwaggerSchema('get', 200, '/nginx/proxy-hosts', data);
				expect(data.map((host) => host.id)).to.include(hostId);
			});
		});

		it('Should serve added domains and stop serving removed ones', () => {
			const added = 'proxy-serving-added.example.com';

			update({ domain_names: [domain, added] }).then((data) => {
				cy.validateSwaggerSchema('put', 200, '/nginx/proxy-hosts/{hostID}', data);
			});
			cy.waitForResponse(`http://${added}/echo-headers`, isExampleSite);
			update({ domain_names: [domain] });
			cy.waitForResponse(`http://${added}/echo-headers`, isDefaultSite);
			cy.waitForResponse(`http://${domain}/echo-headers`, isExampleSite);
		});

		it('Should refuse a domain that another host has', () => {
			const requests = [
				{ url: '/api/nginx/proxy-hosts', body: { forward_scheme: 'http', forward_host: 'examplesite', forward_port: 80 } },
				{ url: '/api/nginx/redirection-hosts', body: { forward_scheme: 'http', forward_http_code: 301, forward_domain_name: 'example.com' } },
				{ url: '/api/nginx/dead-hosts', body: {} },
			];
			for (const { url, body } of requests) {
				cy.apiRequest(token, {
					method: 'POST',
					url:    url,
					body:   { ...body, domain_names: [domain.toUpperCase()] },
				}).then((res) => {
					expect(res.status, url).to.equal(400);
					expect(res.body.error.message).to.contain('is already in use');
				});
			}
		});

		it('Should block common exploits when asked', () => {
			const exploit = `http://${domain}/dashboard?a=http://example.com`;

			cy.waitForResponse(exploit, 200);
			update({ block_exploits: true });
			cy.waitForResponse(exploit, 403);
			cy.waitForResponse(`http://${domain}/dashboard?a=b`, 200);
		});

		it('Should support websockets when asked', () => {
			const upgrade = {
				url:  `http://${domain}/echo-headers`,
				args: ['-H', 'Connection: Upgrade', '-H', 'Upgrade: websocket'],
			};

			cy.waitForResponse(upgrade, 200).its('body').should('not.contain', 'upgrade=websocket');
			update({ allow_websocket_upgrade: true });
			cy.waitForResponse(upgrade, (res) => res.body.includes('upgrade=websocket connection=Upgrade'));
		});

		it('Should send custom locations somewhere else', () => {
			update({
				// Nothing listens here, only the location works
				forward_port: 9,
				locations:    [{
					path:           '/dashboard',
					forward_scheme: 'http',
					forward_host:   'examplesite',
					forward_port:   80,
				}],
			});
			cy.waitForResponse(`http://${domain}/profile`, 502);
			cy.waitForResponse(`http://${domain}/dashboard`, 200);

			update({ forward_port: 80, locations: [] });
			cy.waitForResponse(`http://${domain}/profile`, 200);
		});

		it('Should be able to disable and enable', () => {
			cy.task('backendApiPost', { token, path: `/api/nginx/proxy-hosts/${hostId}/disable` });
			cy.waitForResponse(`http://${domain}/echo-headers`, isDefaultSite);
			cy.apiRequest(token, { method: 'POST', url: `/api/nginx/proxy-hosts/${hostId}/disable` })
				.its('status').should('equal', 400);

			cy.task('backendApiPost', { token, path: `/api/nginx/proxy-hosts/${hostId}/enable` });
			cy.waitForResponse(`http://${domain}/echo-headers`, isExampleSite);
		});

		it('Should be able to delete, which frees the domain', () => {
			cy.task('backendApiDelete', { token, path: `/api/nginx/proxy-hosts/${hostId}` }).then((data) => {
				cy.validateSwaggerSchema('delete', 200, '/nginx/proxy-hosts/{hostID}', data);
				expect(data).to.equal(true);
			});
			cy.waitForResponse(`http://${domain}/echo-headers`, isDefaultSite);

			cy.createProxyHost(token, { domain_names: [domain] }).then((host) => {
				cy.task('backendApiDelete', { token, path: `/api/nginx/proxy-hosts/${host.id}` });
			});
		});
	});

});
