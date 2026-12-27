/// <reference types="cypress" />

describe('Streams', () => {
	let token;

	const certFile = 'website1.pem';
	const keyFile = 'website1.key.pem';

	before(() => {
		cy.createCustomCerts({
			domain: 'website1.example.com',
			certFile,
			keyFile,
		})

		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;
			// Set default site content
			cy.task('backendApiPut', {
				token: token,
				path:  '/api/settings/default-site',
				data: {
					value: 'html',
					meta: {
						html: '<p>yay it works</p>'
					},
				},
			}).then((data) => {
				cy.validateSwaggerSchema('put', 200, '/settings/{settingID}', data);
			});
		});

		cy.task('exec', { command: 'rm -f /test/results/testssl.json' });
	});

	it('Should be able to create TCP Stream', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/streams',
			data:  {
				incoming_port: 1500,
				forwarding_host: '127.0.0.1',
				forwarding_port: 80,
				certificate_id: 0,
				meta: {},
				tcp_forwarding: true,
				udp_forwarding: false
			}
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/streams', data);
			expect(data).to.have.property('id');
			expect(data.id).to.be.greaterThan(0);
			expect(data).to.have.property('enabled', true);
			expect(data).to.have.property('tcp_forwarding', true);
			expect(data).to.have.property('udp_forwarding', false);

			cy.waitForResponse('http://website1.example.com:1500', (res) => res.body.includes('yay it works'));
		});
	});

	it('Should be able to create UDP Stream', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/streams',
			data:  {
				incoming_port: 1501,
				forwarding_host: '127.0.0.1',
				forwarding_port: 80,
				certificate_id: 0,
				meta: {},
				tcp_forwarding: false,
				udp_forwarding: true
			}
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/streams', data);
			expect(data).to.have.property('id');
			expect(data.id).to.be.greaterThan(0);
			expect(data).to.have.property('enabled', true);
			expect(data).to.have.property('tcp_forwarding', false);
			expect(data).to.have.property('udp_forwarding', true);
		});
	});

	it('Should be able to create TCP/UDP Stream', () => {
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/streams',
			data:  {
				incoming_port: 1502,
				forwarding_host: '127.0.0.1',
				forwarding_port: 80,
				certificate_id: 0,
				meta: {},
				tcp_forwarding: true,
				udp_forwarding: true
			}
		}).then((data) => {
			cy.validateSwaggerSchema('post', 201, '/nginx/streams', data);
			expect(data).to.have.property('id');
			expect(data.id).to.be.greaterThan(0);
			expect(data).to.have.property('enabled', true);
			expect(data).to.have.property('tcp_forwarding', true);
			expect(data).to.have.property('udp_forwarding', true);

			cy.waitForResponse('http://website1.example.com:1502', (res) => res.body.includes('yay it works'));
		});
	});

	it('Should be able to create SSL TCP Stream', () => {
		let certID = 0;

		// Create custom cert
		cy.task('backendApiPost', {
			token: token,
			path:  '/api/nginx/certificates',
			data:  {
				provider: "other",
				nice_name: "Custom Certificate for SSL Stream",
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

				// Create the stream
				cy.task('backendApiPost', {
					token: token,
					path:  '/api/nginx/streams',
					data:  {
						incoming_port: 1503,
						forwarding_host: '127.0.0.1',
						forwarding_port: 80,
						certificate_id: certID,
						meta: {},
						tcp_forwarding: true,
						udp_forwarding: false
					}
				}).then((data) => {
					cy.validateSwaggerSchema('post', 201, '/nginx/streams', data);
					expect(data).to.have.property('id');
					expect(data.id).to.be.greaterThan(0);
					expect(data).to.have.property("enabled", true);
					expect(data).to.have.property('tcp_forwarding', true);
					expect(data).to.have.property('udp_forwarding', false);
					expect(data).to.have.property('certificate_id', certID);

					// Check the ssl termination
					cy.task('log', '[testssl.sh] Running ...');
					cy.task('exec', {
						command: '/testssl/testssl.sh --quiet --add-ca="$(/bin/mkcert -CAROOT)/rootCA.pem" --jsonfile=/test/results/testssl.json website1.example.com:1503',
					}, {
						timeout: 120000, // 2 minutes
					}).then((result) => {
						cy.task('log', `[testssl.sh] ${result.stdout}`);

						const allowedSeverities = ["INFO", "OK", "LOW", "MEDIUM"];
						const ignoredIDs = [
							'cert_chain_of_trust',
							'cert_extlifeSpan',
							'cert_revocation',
							'engine_problem',
							'overall_grade',
						];

						cy.readFile('/test/results/testssl.json').then((data) => {
							// Parse each array item
							for (let i = 0; i < data.length; i++) {
								const item = data[i];
								if (ignoredIDs.includes(item.id)) {
									continue;
								}
								expect(item.severity).to.be.oneOf(allowedSeverities);
							}
						});
					});
				});
			});
		});
	});

	it('Should be able to List Streams', () => {
		cy.task('backendApiGet', {
			token: token,
			path:  '/api/nginx/streams?expand=owner,certificate',
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/nginx/streams', data);
			expect(data.length).to.be.greaterThan(0);
			expect(data[0]).to.have.property('id');
			expect(data[0]).to.have.property('enabled');
		});
	});

	describe('Changing a stream', () => {
		const port = 1504;
		const movedPort = 1505;
		let streamId;

		const isOpen = (res) => res.status === 200;
		// curl exits with 7 when the connection is refused
		const isClosed = (res) => res.exitCode === 7;
		const url = (p) => `http://website1.example.com:${p}/dashboard`;

		before(() => {
			cy.task('backendApiPost', {
				token: token,
				path:  '/api/nginx/streams',
				data:  {
					incoming_port:   port,
					forwarding_host: 'examplesite',
					forwarding_port: 80,
					tcp_forwarding:  true,
					udp_forwarding:  false,
				},
			}).then((data) => {
				streamId = data.id;
			});
			cy.waitForResponse(url(port), isOpen);
		});

		it('Should be able to get and search', () => {
			cy.task('backendApiGet', { token, path: `/api/nginx/streams/${streamId}` }).then((data) => {
				cy.validateSwaggerSchema('get', 200, '/nginx/streams/{streamID}', data);
			});
			cy.task('backendApiGet', { token, path: `/api/nginx/streams?query=${port}` }).then((data) => {
				expect(data.map((stream) => stream.id)).to.deep.equal([streamId]);
			});
		});

		it('Should move to another port', () => {
			cy.task('backendApiPut', {
				token: token,
				path:  `/api/nginx/streams/${streamId}`,
				data:  { incoming_port: movedPort },
			}).then((data) => {
				cy.validateSwaggerSchema('put', 200, '/nginx/streams/{streamID}', data);
				expect(data.incoming_port).to.equal(movedPort);
			});
			cy.waitForResponse(url(movedPort), isOpen);
			cy.waitForResponse(url(port), isClosed);
		});

		it('Should close the port when disabled and open it when enabled', () => {
			cy.task('backendApiPost', { token, path: `/api/nginx/streams/${streamId}/disable` }).then((data) => {
				cy.validateSwaggerSchema('post', 200, '/nginx/streams/{streamID}/disable', data);
			});
			cy.waitForResponse(url(movedPort), isClosed);

			cy.task('backendApiPost', { token, path: `/api/nginx/streams/${streamId}/enable` }).then((data) => {
				cy.validateSwaggerSchema('post', 200, '/nginx/streams/{streamID}/enable', data);
			});
			cy.waitForResponse(url(movedPort), isOpen);
		});

		it('Should close the port when deleted', () => {
			cy.task('backendApiDelete', { token, path: `/api/nginx/streams/${streamId}` }).then((data) => {
				cy.validateSwaggerSchema('delete', 200, '/nginx/streams/{streamID}', data);
				expect(data).to.equal(true);
			});
			cy.waitForResponse(url(movedPort), isClosed);
		});
	});
});
