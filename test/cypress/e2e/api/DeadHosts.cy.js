/// <reference types="cypress" />

describe('404 Hosts endpoints', () => {
	const domain = 'dead.example.com';
	const secondDomain = 'dead-too.example.com';

	let token;
	let hostId;
	let certId;

	const isDefaultSite = (res) => res.status === 200 && res.body.includes('default site');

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

	it('Should be able to create a 404 host', () => {
		cy.waitForResponse(`http://${domain}/`, isDefaultSite);
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/dead-hosts',
			data:  { domain_names: [domain] },
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/dead-hosts', data);
			expect(data).to.have.property('enabled', true);
			hostId = data.id;
		});
		cy.waitForResponse(`http://${domain}/`, 404);
		cy.waitForResponse(`http://${domain}/any/path`, 404);
	});

	it('Should be able to get and list 404 hosts', () => {
		cy.task('backendApiGet', { token, path: `/api/nginx/dead-hosts/${hostId}` }).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/dead-hosts/{hostID}', data);
			expect(data.domain_names).to.deep.equal([domain]);
		});
		cy.task('backendApiGet', { token, path: '/api/nginx/dead-hosts' }).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/dead-hosts', data);
			expect(data.map((host) => host.id)).to.include(hostId);
		});
	});

	it('Should be able to add a domain and SSL', () => {
		cy.createUploadedCertificate(token, domain).then((id) => {
			certId = id;
			cy.task('backendApiPut', {
				token: token,
				path:  `/api/nginx/dead-hosts/${hostId}`,
				data:  { domain_names: [domain, secondDomain], certificate_id: id, ssl_forced: true },
			}).then((data) => {
				cy.validateSwaggerSchema('put', 200, '/nginx/dead-hosts/{hostID}', data);
				expect(data).to.have.property('ssl_forced', true);
			});
		});
		cy.waitForResponse(`https://${domain}/`, 404);
		cy.waitForResponse(`http://${secondDomain}/`, 301);
	});

	it('Should be able to disable and enable', () => {
		cy.task('backendApiPost', { token, path: `/api/nginx/dead-hosts/${hostId}/disable` }).then((data) => {
			cy.validateSwaggerSchema('post', 200, '/nginx/dead-hosts/{hostID}/disable', data);
		});
		cy.waitForResponse(`http://${domain}/`, isDefaultSite);

		cy.task('backendApiPost', { token, path: `/api/nginx/dead-hosts/${hostId}/enable` }).then((data) => {
			cy.validateSwaggerSchema('post', 200, '/nginx/dead-hosts/{hostID}/enable', data);
		});
		cy.waitForResponse(`https://${domain}/`, 404);
	});

	it('Should be able to delete', () => {
		cy.task('backendApiDelete', { token, path: `/api/nginx/dead-hosts/${hostId}` }).then((data) => {
			cy.validateSwaggerSchema('delete', 200, '/nginx/dead-hosts/{hostID}', data);
			expect(data).to.equal(true);
		});
		cy.waitForResponse(`http://${domain}/`, isDefaultSite);
		cy.task('backendApiDelete', { token, path: `/api/nginx/certificates/${certId}` });
	});
});
