/// <reference types="cypress" />

describe('Certificates endpoints', () => {
	let token;
	let certID;

	const certFile = 'test.example.com.pem';
	const keyFile = 'test.example.com-key.pem';

	before(() => {
		cy.createCustomCerts({
			domain: 'test.example.com',
			certFile,
			keyFile,
		})

		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;
		});
	});

	it('Validate custom certificate', () => {
		cy.task('backendApiPostFiles', {
			token: token,
			path:  '/api/nginx/certificates/validate',
			files:  {
				certificate: certFile,
				certificate_key: keyFile,
			},
		}).then((data) => {
			cy.validateSwaggerSchema('post', 200, '/nginx/certificates/validate', data);
			expect(data).to.have.property('certificate');
			expect(data).to.have.property('certificate_key');
		});
	});

	it('Unauthenticated user cannot validate custom certificate', () => {
		cy.task('backendApiPostFiles', {
			path:          '/api/nginx/certificates/validate',
			files:         {
				certificate:     certFile,
				certificate_key: keyFile,
			},
			returnOnError: true,
		}).then((data) => {
			expect(data.error.code).to.equal(403);
		});
	});

	it('User with certificates view permission cannot validate custom certificate', () => {
		const viewer = {
			email:  'viewer@example.com',
			secret: 'changeme',
		};

		cy.task('backendApiPost', {
			token: token,
			path:  '/api/users',
			data:  {
				name:     'Certificate Viewer',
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

			cy.getToken(null, {identity: viewer.email, secret: viewer.secret}).then((viewerToken) => {
				cy.task('backendApiPostFiles', {
					token:         viewerToken,
					path:          '/api/nginx/certificates/validate',
					files:         {
						certificate:     certFile,
						certificate_key: keyFile,
					},
					returnOnError: true,
				}).then((data) => {
					expect(data.error.code).to.equal(403);
				});
			});
		});
	});

	it('Custom certificate lifecycle', () => {
		// Create custom cert
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/certificates',
			data:  {
				provider: "other",
				nice_name: "Test Certificate",
			},
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/certificates', data);
			expect(data).to.have.property('id');
			certID = data.id;

			// Upload files
			cy.task('backendApiPostFiles', {
				token: token,
				path:  `/api/nginx/certificates/${certID}/upload`,
				files:  {
					certificate: certFile,
					certificate_key: keyFile,
				},
			}).then((data) => {
				cy.validateSwaggerSchema('post', 200, '/nginx/certificates/{certID}/upload', data);
				expect(data).to.have.property('certificate');
				expect(data).to.have.property('certificate_key');

				// Get all certs
				cy.task('backendApiGet', {
					token: token,
					path:  '/api/nginx/certificates?expand=owner'
				}).then((data) => {
					cy.validateSwaggerSchema('get', 200, '/nginx/certificates', data);
					expect(data.length).to.be.greaterThan(0);
					const cert = data.find((c) => c.id === certID);
					expect(cert.meta).to.have.property('certificate');
					expect(cert.meta).to.not.have.property('certificate_key');

					// Delete cert
					cy.task('backendApiDelete', {
						token: token,
						path:  `/api/nginx/certificates/${certID}`
					}).then((data) => {
						cy.validateSwaggerSchema('delete', 200, '/nginx/certificates/{certID}', data);
						expect(data).to.be.equal(true);
					});
				});
			});
		});
	});

	it('Certificate in use by a host cannot be deleted', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/certificates',
			data:  {
				provider:  'other',
				nice_name: 'In Use Certificate',
			},
		}).then((cert) => {
			cy.task('backendApiPostFiles', {
				token: token,
				path:  `/api/nginx/certificates/${cert.id}/upload`,
				files: {
					certificate:     certFile,
					certificate_key: keyFile,
				},
			}).then(() => {
				cy.task('backendApiPost', {
					token: token,
					path:  '/api/nginx/proxy-hosts',
					data:  {
						domain_names:   ['cert-in-use.example.com'],
						forward_scheme: 'http',
						forward_host:   '1.1.1.1',
						forward_port:   80,
						access_list_id: 0,
						certificate_id: cert.id,
						meta:           { dns_challenge: false },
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
					cy.task('backendApiDelete', {
						token:         token,
						path:          `/api/nginx/certificates/${cert.id}`,
						returnOnError: true,
					}).then((data) => {
						cy.validateSwaggerSchema('delete', 400, '/nginx/certificates/{certID}', data);
						expect(data.error.code).to.equal(400);
						expect(data.error.message).to.contain('in use by 1 proxy host');
					});

					// Still there
					cy.task('backendApiGet', {
						token: token,
						path:  `/api/nginx/certificates/${cert.id}`,
					}).then((data) => {
						expect(data.id).to.equal(cert.id);
					});

					// Once the host no longer uses it, it can be deleted
					cy.task('backendApiDelete', {
						token: token,
						path:  `/api/nginx/proxy-hosts/${host.id}`,
					});
					cy.task('backendApiDelete', {
						token: token,
						path:  `/api/nginx/certificates/${cert.id}`,
					}).then((data) => {
						expect(data).to.be.equal(true);
					});
				});
			});
		});
	});

	it('Request Certificate - CVE-2024-46256/CVE-2024-46257', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/certificates',
			data:  {
				domain_names: ['test.com"||echo hello-world||\\\\n test.com"'],
				meta:         {
					dns_challenge: false,
				},
				provider: 'letsencrypt',
			},
			returnOnError: true,
		}).then((data) => {
			cy.validateSwaggerSchema('post', 400, '/nginx/certificates', data);
			expect(data).to.have.property('error');
			expect(data.error).to.have.property('message');
			expect(data.error).to.have.property('code');
			expect(data.error.code).to.equal(400);
			expect(data.error.message).to.contain('data/domain_names/0 must match pattern');
		});
	});

	it('Certificate and key that do not belong together are refused', () => {
		cy.createCustomCerts({
			domain:   'other.example.com',
			certFile: 'other.example.com.pem',
			keyFile:  'other.example.com-key.pem',
		});
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/certificates',
			data:  { provider: 'other', nice_name: 'Mismatched' },
		}).then((cert) => {
			cy.task('backendApiPostFiles', {
				token:         token,
				path:          `/api/nginx/certificates/${cert.id}/upload`,
				files:         { certificate: certFile, certificate_key: 'other.example.com-key.pem' },
				returnOnError: true,
			}).then((data) => {
				expect(data.error.code).to.equal(400);
			});
			cy.task('backendApiDelete', { token, path: `/api/nginx/certificates/${cert.id}` });
		});
	});

	it('Custom certificates cannot be renewed or downloaded', () => {
		cy.createUploadedCertificate(token, 'custom-only.example.com').then((id) => {
			cy.apiRequest(token, { method: 'POST', url: `/api/nginx/certificates/${id}/renew` })
				.its('status').should('equal', 400);
			cy.apiRequest(token, { url: `/api/nginx/certificates/${id}/download` })
				.its('status').should('equal', 400);
			cy.task('backendApiDelete', { token, path: `/api/nginx/certificates/${id}` });
		});
	});

	it('DNS providers can be listed', () => {
		cy.task('backendApiGet', { token, path: '/api/nginx/certificates/dns-providers' }).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/certificates/dns-providers', data);
			expect(data.map((provider) => provider.id)).to.include('powerdns');
		});
	});

	it('HTTP test refuses domains that are not valid', () => {
		for (const domains of [[], ['not a domain;']]) {
			cy.apiRequest(token, {
				method: 'POST',
				url:    '/api/nginx/certificates/test-http',
				body:   { domains },
			}).its('status').should('equal', 400);
		}
	});
});
