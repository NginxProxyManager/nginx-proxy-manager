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
				access_list_id: '0',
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

	it('Should trust X-Forwarded-Proto in custom locations', () => {
		const domain   = 'trust-proto.example.com';
		const certFile = 'trust-proto.pem';
		const keyFile  = 'trust-proto.key.pem';

		// What a TLS-terminating proxy in front sends: plain http, with the original scheme in a header
		const request = (header = '') => cy.task('exec', {
			command: `curl --noproxy '*' -s -w '\n%{http_code}' -H 'Host: ${domain}' ${header} http://fullstack/dashboard`,
		}).then((result) => result.stdout);

		cy.createCustomCerts({ domain, certFile, keyFile });

		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/certificates',
			data:  {
				provider:  'other',
				nice_name: 'Custom Certificate for forwarded proto',
			},
		}).then((cert) => {
			cy.task('backendApiPostFiles', {
				token: token,
				path:  `/api/nginx/certificates/${cert.id}/upload`,
				files: {
					certificate:     certFile,
					certificate_key: keyFile,
				},
			});

			cy.task('backendApiPost', {
				token: token,
				path:  '/api/nginx/proxy-hosts',
				data:  {
					domain_names:          [domain],
					forward_scheme:        'http',
					forward_host:          'examplesite',
					forward_port:          80,
					certificate_id:        cert.id,
					ssl_forced:            true,
					trust_forwarded_proto: true,
					locations:             [
						{
							path:           '/dashboard',
							forward_scheme: 'http',
							forward_host:   'examplesite',
							forward_port:   80,
						},
					],
				},
			}).then((host) => {
				expect(host).to.have.property('trust_forwarded_proto', true);

				// nginx reloads are signalled and return immediately, so retry
				cy.waitUntil(() => request("-H 'X-Forwarded-Proto: https'").then((output) => {
					return output.includes('this is the dashboard page');
				}), { timeout: 15000, interval: 500 });

				// Force SSL still applies without the header
				cy.waitUntil(() => request().then((output) => output.endsWith('\n301')), { timeout: 15000, interval: 500 });

				cy.task('backendApiDelete', {
					token: token,
					path:  `/api/nginx/proxy-hosts/${host.id}`,
				});
				cy.task('backendApiDelete', {
					token: token,
					path:  `/api/nginx/certificates/${cert.id}`,
				});
			});
		});
	});

});
