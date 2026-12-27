/// <reference types="cypress" />

describe('Redirection Hosts endpoints', () => {
	const domain = 'redirection.example.com';
	const target = 'target.example.com';

	let token;
	let hostId;
	let certId;

	const update = (data) => cy.task('backendApiPut', {
		token: token,
		path:  `/api/nginx/redirection-hosts/${hostId}`,
		data:  data,
	});

	const expectRedirect = (url, code, location) => {
		cy.waitForResponse(url, (res) => res.status === code && res.headers.location === location);
	};

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;
			// What a domain without a host gets
			cy.setDefaultSite(token, 'html', { html: 'default site' });
		});
	});

	after(() => {
		cy.setDefaultSite(token, 'congratulations');
	});

	it('Should be able to create a redirection host', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/redirection-hosts',
			data:  {
				domain_names:        [domain],
				forward_scheme:      'https',
				forward_domain_name: target,
				forward_http_code:   301,
				preserve_path:       false,
			},
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/redirection-hosts', data);
			expect(data).to.have.property('enabled', true);
			hostId = data.id;
		});
		expectRedirect(`http://${domain}/some/path?a=b`, 301, `https://${target}`);
	});

	it('Should be able to get and list redirection hosts', () => {
		cy.task('backendApiGet', { token, path: `/api/nginx/redirection-hosts/${hostId}` }).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/redirection-hosts/{hostID}', data);
			expect(data.domain_names).to.deep.equal([domain]);
		});
		cy.task('backendApiGet', { token, path: '/api/nginx/redirection-hosts' }).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/redirection-hosts', data);
			expect(data.map((host) => host.id)).to.include(hostId);
		});
	});

	it('Should keep the path when asked', () => {
		update({ preserve_path: true }).then((data) => {
			cy.validateSwaggerSchema('put', 200, '/nginx/redirection-hosts/{hostID}', data);
		});
		expectRedirect(`http://${domain}/some/path?a=b`, 301, `https://${target}/some/path?a=b`);
	});

	it('Should use the chosen status code', () => {
		for (const code of [302, 307, 308]) {
			update({ forward_http_code: code });
			expectRedirect(`http://${domain}/`, code, `https://${target}/`);
		}
		cy.apiRequest(token, {
			method: 'PUT',
			url:    `/api/nginx/redirection-hosts/${hostId}`,
			body:   { forward_http_code: 200 },
		}).its('status').should('equal', 400);
	});

	it('Should keep the scheme of the request when it is auto', () => {
		cy.createUploadedCertificate(token, domain).then((id) => {
			certId = id;
			update({ forward_scheme: 'auto', certificate_id: id });
		});
		expectRedirect(`http://${domain}/`, 308, `http://${target}/`);
		expectRedirect(`https://${domain}/`, 308, `https://${target}/`);
	});

	it('Should be able to disable and enable', () => {
		cy.task('backendApiPost', { token, path: `/api/nginx/redirection-hosts/${hostId}/disable` }).then((data) => {
			cy.validateSwaggerSchema('post', 200, '/nginx/redirection-hosts/{hostID}/disable', data);
		});
		cy.waitForResponse(`http://${domain}/`, (res) => res.body.includes('default site'));

		cy.task('backendApiPost', { token, path: `/api/nginx/redirection-hosts/${hostId}/enable` }).then((data) => {
			cy.validateSwaggerSchema('post', 200, '/nginx/redirection-hosts/{hostID}/enable', data);
		});
		cy.waitForResponse(`http://${domain}/`, 308);
	});

	it('Should be able to delete', () => {
		cy.task('backendApiDelete', { token, path: `/api/nginx/redirection-hosts/${hostId}` }).then((data) => {
			cy.validateSwaggerSchema('delete', 200, '/nginx/redirection-hosts/{hostID}', data);
			expect(data).to.equal(true);
		});
		cy.waitForResponse(`http://${domain}/`, (res) => res.body.includes('default site'));
		cy.task('backendApiDelete', { token, path: `/api/nginx/certificates/${certId}` });
	});
});
