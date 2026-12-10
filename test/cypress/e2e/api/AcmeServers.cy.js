/// <reference types="cypress" />

describe('ACME Servers endpoints', () => {
	let token;
	let viewerToken;
	let serverID;
	let certID;

	// The step-ca instance in the dev and CI stacks
	const directoryUrl = 'https://ca.internal/acme/acme/directory';

	const viewer = {
		email:  'acmeviewer@example.com',
		secret: 'changeme',
	};

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;

			cy.task('backendApiPost', {
				token: token,
				path:  '/api/users',
				data:  {
					name:     'ACME Viewer',
					nickname: 'Viewer',
					email:    viewer.email,
					roles:    ['user'],
					auth:     {
						type:   'password',
						secret: viewer.secret,
					},
				},
			}).then((user) => {
				cy.task('backendApiPut', {
					token: token,
					path:  `/api/users/${user.id}/permissions`,
					data:  {
						certificates: 'view',
					},
				});

				cy.getToken(null, {identity: viewer.email, secret: viewer.secret}).then((tok) => {
					viewerToken = tok;
				});
			});
		});
	});

	it('Should be able to create an ACME server', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/acme-servers',
			data:  {
				name:          'Step CA',
				directory_url: directoryUrl,
			},
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/acme-servers', data);
			expect(data.id).to.be.greaterThan(0);
			expect(data.directory_url).to.equal(directoryUrl);
			serverID = data.id;
		});
	});

	it('Should reject a directory URL that is not https', () => {
		cy.task('backendApiPost', {
			token:         token,
			path:          '/api/nginx/acme-servers',
			data:          {
				name:          'Plain HTTP',
				directory_url: 'http://ca.internal/acme/acme/directory',
			},
			returnOnError: true,
		}).then((data) => {
			expect(data.error.code).to.equal(400);
		});
	});

	it('Should reject a CA bundle that is not a PEM certificate', () => {
		cy.task('backendApiPost', {
			token:         token,
			path:          '/api/nginx/acme-servers',
			data:          {
				name:          'Bad bundle',
				directory_url: directoryUrl,
				ca_bundle:     'not a certificate',
			},
			returnOnError: true,
		}).then((data) => {
			expect(data.error.code).to.equal(400);
		});
	});

	it('Should be able to get and update an ACME server', () => {
		cy.task('backendApiGet', {
			token: token,
			path:  `/api/nginx/acme-servers/${serverID}`,
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/acme-servers/{serverID}', data);
			expect(data.name).to.equal('Step CA');
		});

		cy.task('backendApiPut', {
			token: token,
			path:  `/api/nginx/acme-servers/${serverID}`,
			data:  {
				name: 'Step CA (internal)',
			},
		}).then((data) => {
			cy.validateSwaggerSchema('put', 200, '/nginx/acme-servers/{serverID}', data);
			expect(data.name).to.equal('Step CA (internal)');
		});
	});

	it('User with certificates view permission can list but not manage ACME servers', () => {
		cy.task('backendApiGet', {
			token: viewerToken,
			path:  '/api/nginx/acme-servers',
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/acme-servers', data);
			const server = data.find((s) => s.id === serverID);
			expect(server).to.deep.equal({
				id:            serverID,
				name:          'Step CA (internal)',
				directory_url: directoryUrl,
			});
		});

		cy.task('backendApiPost', {
			token:         viewerToken,
			path:          '/api/nginx/acme-servers',
			data:          {
				name:          'Not allowed',
				directory_url: directoryUrl,
			},
			returnOnError: true,
		}).then((data) => {
			expect(data.error.code).to.equal(403);
		});

		cy.task('backendApiGet', {
			token:         viewerToken,
			path:          `/api/nginx/acme-servers/${serverID}`,
			returnOnError: true,
		}).then((data) => {
			expect(data.error.code).to.equal(403);
		});
	});

	it('Should refuse a certificate for an ACME server that does not exist', () => {
		cy.task('backendApiPost', {
			token:         token,
			path:          '/api/nginx/certificates',
			data:          {
				domain_names:   ['website3.example.com'],
				meta:           {
					dns_challenge: false,
				},
				provider:       'letsencrypt',
				acme_server_id: 999999,
			},
			returnOnError: true,
		}).then((data) => {
			expect(data.error.code).to.equal(400);
		});
	});

	it('Should be able to issue a certificate from the ACME server', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/certificates',
			data:  {
				domain_names:   ['website3.example.com'],
				meta:           {
					dns_challenge:            true,
					dns_provider:             'powerdns',
					dns_provider_credentials: 'dns_powerdns_api_url = http://ns1.pdns:8081\r\ndns_powerdns_api_key = npm',
					propagation_seconds:      5,
				},
				provider:       'letsencrypt',
				acme_server_id: serverID,
			},
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/certificates', data);
			expect(data.id).to.be.greaterThan(0);
			expect(data.acme_server_id).to.equal(serverID);
			certID = data.id;
		});

		cy.task('backendApiGet', {
			token: token,
			path:  `/api/nginx/certificates/${certID}?expand=acme_server`,
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/certificates/{certID}', data);
			expect(data.acme_server).to.deep.equal({
				id:            serverID,
				name:          'Step CA (internal)',
				directory_url: directoryUrl,
			});
		});
	});

	it('Should be able to renew a certificate from the ACME server', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  `/api/nginx/certificates/${certID}/renew`,
		}).then((data) => {
			expect(data.id).to.equal(certID);
		});
	});

	it('Should not change the directory URL or delete an ACME server that is in use', () => {
		cy.task('backendApiPut', {
			token:         token,
			path:          `/api/nginx/acme-servers/${serverID}`,
			data:          {
				directory_url: 'https://other.internal/acme/directory',
			},
			returnOnError: true,
		}).then((data) => {
			expect(data.error.code).to.equal(400);
		});

		cy.task('backendApiDelete', {
			token:         token,
			path:          `/api/nginx/acme-servers/${serverID}`,
			returnOnError: true,
		}).then((data) => {
			expect(data.error.code).to.equal(400);
		});
	});

	it('Should be able to delete the ACME server once no certificate uses it', () => {
		cy.task('backendApiDelete', {
			token: token,
			path:  `/api/nginx/certificates/${certID}`,
		}).then((data) => {
			expect(data).to.equal(true);
		});

		cy.task('backendApiDelete', {
			token: token,
			path:  `/api/nginx/acme-servers/${serverID}`,
		}).then((data) => {
			cy.validateSwaggerSchema('delete', 200, '/nginx/acme-servers/{serverID}', data);
			expect(data).to.equal(true);
		});
	});
});
