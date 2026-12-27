/// <reference types="cypress" />

describe('Full Certificate Provisions', () => {
	let token;

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;
		});
	});

	it('Should be able to create new http certificate', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/certificates',
			data:  {
				domain_names: [
					'website1.example.com'
				],
				meta: {
					dns_challenge: false
				},
				provider: 'letsencrypt'
			}
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/certificates', data);
			expect(data).to.have.property('id');
			expect(data.id).to.be.greaterThan(0);
			expect(data.provider).to.be.equal('letsencrypt');
		});
	});

	it('Should be able to create new DNS certificate with Powerdns', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/certificates',
			data:  {
				domain_names: [
					'website2.example.com'
				],
				meta: {
					dns_challenge: true,
					dns_provider: 'powerdns',
					dns_provider_credentials: 'dns_powerdns_api_url = http://ns1.pdns:8081\r\ndns_powerdns_api_key = npm',
					propagation_seconds: 5,
				},
				provider: 'letsencrypt'
			}
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/certificates', data);
			expect(data).to.have.property('id');
			expect(data.id).to.be.greaterThan(0);
			expect(data.provider).to.be.equal('letsencrypt');
			expect(data.meta.dns_provider).to.be.equal('powerdns');
		});
	});

	describe('Using a provisioned certificate', () => {
		const domain = 'website3.example.com';
		let certId;
		let hostId;

		before(() => {
			cy.task('backendApiPost', {
				token: token,
				path:  '/api/nginx/certificates',
				data:  { domain_names: [domain], meta: { dns_challenge: false }, provider: 'letsencrypt' },
			}).then((cert) => {
				certId = cert.id;
				cy.createProxyHost(token, { domain_names: [domain], certificate_id: cert.id }).then((host) => {
					hostId = host.id;
				});
			});
			cy.waitForResponse(`https://${domain}/dashboard`, 200);
		});

		after(() => {
			cy.task('backendApiDelete', { token, path: `/api/nginx/proxy-hosts/${hostId}` });
			cy.task('backendApiDelete', { token, path: `/api/nginx/certificates/${certId}` });
		});

		it('Should serve the new certificate after renewing it', () => {
			// nginx keeps certificates across reloads unless their modification time,
			// in whole seconds, has changed
			cy.wait(1100);

			cy.task('servedCertificateSerial', { servername: domain }).then((before) => {
				expect(before).to.be.a('string');
				cy.task('backendApiPost', { token, path: `/api/nginx/certificates/${certId}/renew` }).then((data) => {
					cy.validateSwaggerSchema('post', 200, '/nginx/certificates/{certID}/renew', data);
				});
				cy.waitUntil(() => cy.task('servedCertificateSerial', { servername: domain }).then((serial) => (
					serial !== null && serial !== before
				)), { timeout: 15000, interval: 500, errorMsg: 'The old certificate is still being served' });
			});
		});

		it('Should be able to download it', () => {
			cy.request({
				url:      `/api/nginx/certificates/${certId}/download`,
				headers:  { Authorization: `Bearer ${token}` },
				encoding: 'binary',
			}).then((res) => {
				expect(res.headers['content-type']).to.contain('application/zip');
				// The names of files in a zip are not compressed
				expect(res.body.slice(0, 2)).to.equal('PK');
				expect(res.body).to.contain('fullchain.pem');
				expect(res.body).to.contain('privkey.pem');
			});
		});

		it('Should request one along with a new host', () => {
			const newDomain = 'website4.example.com';
			cy.createProxyHost(token, {
				domain_names:   [newDomain],
				certificate_id: 'new',
				ssl_forced:     true,
				meta:           { dns_challenge: false },
			}).then((host) => {
				expect(host.certificate_id).to.be.greaterThan(0);
				expect(host.ssl_forced).to.equal(true);
				cy.waitForResponse(`https://${newDomain}/dashboard`, 200);
				cy.task('backendApiDelete', { token, path: `/api/nginx/proxy-hosts/${host.id}` });
				cy.task('backendApiDelete', { token, path: `/api/nginx/certificates/${host.certificate_id}` });
			});
		});
	});
});
