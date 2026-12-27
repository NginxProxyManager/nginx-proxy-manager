/// <reference types="cypress" />

describe('SSL options of proxy hosts', () => {
	const domain = 'proxy-ssl.example.com';
	const sslOff = {
		certificate_id:  0,
		ssl_forced:      false,
		http2_support:   false,
		hsts_enabled:    false,
		hsts_subdomains: false,
	};

	// The default site can also answer with a 200
	const isServed = (res) => res.status === 200 && res.body.startsWith('host=');

	let token;
	let certId;
	let hostId;

	const update = (data) => cy.task('backendApiPut', {
		token: token,
		path:  `/api/nginx/proxy-hosts/${hostId}`,
		data:  data,
	});

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;
			cy.createUploadedCertificate(token, domain).then((id) => {
				certId = id;
				cy.createProxyHost(token, { domain_names: [domain], certificate_id: id }).then((host) => {
					cy.validateSwaggerSchema('post', 201, '/nginx/proxy-hosts', host);
					hostId = host.id;
				});
			});
		});
	});

	after(() => {
		cy.task('backendApiDelete', { token, path: `/api/nginx/proxy-hosts/${hostId}` });
		cy.task('backendApiDelete', { token, path: `/api/nginx/certificates/${certId}` });
	});

	it('Serves both http and https, without any of the options', () => {
		cy.waitForResponse(`https://${domain}/echo-headers`, isServed).then((res) => {
			expect(res.httpVersion).to.equal('1.1');
			expect(res.headers).to.not.have.property('strict-transport-security');
		});
		cy.waitForResponse(`http://${domain}/echo-headers`, isServed);
	});

	it('Force SSL redirects http and keeps the path', () => {
		update({ ssl_forced: true });
		cy.waitForResponse(`http://${domain}/echo-headers?a=b`, 301).then((res) => {
			expect(res.headers.location).to.equal(`https://${domain}/echo-headers?a=b`);
		});
		cy.waitForResponse(`https://${domain}/echo-headers`, isServed);
	});

	it('Force SSL only trusts X-Forwarded-Proto when told to', () => {
		const forwarded = { url: `http://${domain}/echo-headers`, args: ['-H', 'X-Forwarded-Proto: https'] };

		cy.waitForResponse(forwarded, 301);
		update({ trust_forwarded_proto: true });
		cy.waitForResponse(forwarded, isServed);
		cy.waitForResponse(`http://${domain}/echo-headers`, 301);
	});

	it('HTTP/2 can be turned on', () => {
		update({ http2_support: true });
		cy.waitForResponse(`https://${domain}/echo-headers`, (res) => isServed(res) && res.httpVersion === '2');
	});

	it('HSTS adds the header, with subdomains when asked', () => {
		const hsts = (res) => res.headers['strict-transport-security'];

		update({ hsts_enabled: true });
		cy.waitForResponse(`https://${domain}/echo-headers`, (res) => hsts(res) === 'max-age=63072000; preload');
		update({ hsts_subdomains: true });
		cy.waitForResponse(`https://${domain}/echo-headers`, (res) => /includeSubDomains/.test(hsts(res)));
	});

	it('HSTS is turned off along with Force SSL', () => {
		update({ ssl_forced: false }).then((host) => {
			expect(host).to.include({ ssl_forced: false, hsts_enabled: false, hsts_subdomains: false, http2_support: true });
		});
		cy.waitForResponse(`http://${domain}/echo-headers`, isServed);
		cy.waitForResponse(`https://${domain}/echo-headers`, (res) => (
			isServed(res) && !res.headers['strict-transport-security']
		));
	});

	it('Removing the certificate turns every option off', () => {
		update({ ssl_forced: true, hsts_enabled: true, hsts_subdomains: true }).then((host) => {
			expect(host).to.include({ ssl_forced: true, hsts_enabled: true, hsts_subdomains: true });
		});
		update({ certificate_id: 0 }).then((host) => {
			expect(host).to.include(sslOff);
		});
		cy.waitForResponse(`http://${domain}/echo-headers`, isServed);
		// nothing is served for the domain on 443 any more
		cy.waitForResponse(`https://${domain}/echo-headers`, (res) => res.status === 0);
	});
});
