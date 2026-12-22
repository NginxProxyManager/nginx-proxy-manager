/// <reference types="cypress" />

describe('Proxy Host Logs Summary and Log Viewer Since Filter', () => {
	const otherUser = {
		email:  'other-logs@example.com',
		secret: 'changeme',
	};

	const noPermUser = {
		email:  'noperm-logs@example.com',
		secret: 'changeme',
	};

	const grantedUser = {
		email:  'granted-logs@example.com',
		secret: 'changeme',
	};

	let token;
	let hostId;
	let otherUserToken;
	let noPermToken;
	let grantedUserToken;

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;

			// Create a proxy host owned by admin for testing logs summary
			cy.task('backendApiPost', {
				token: token,
				path:  '/api/nginx/proxy-hosts',
				data:  {
					domain_names:            ['logs-test.example.com'],
					forward_scheme:          'http',
					forward_host:            '127.0.0.1',
					forward_port:            80,
					access_list_id:          '0',
					certificate_id:          0,
					meta:                    { dns_challenge: false },
					advanced_config:         '',
					locations:               [],
					block_exploits:          false,
					caching_enabled:         false,
					allow_websocket_upgrade: false,
					http2_support:           false,
					hsts_enabled:            false,
					hsts_subdomains:         false,
					ssl_forced:              false,
				},
			}).then((data) => {
				hostId = data.id;
			});

			// Non-admin user with proxy_hosts view permission scoped to own hosts
			cy.task('backendApiPost', {
				token: token,
				path:  '/api/users',
				data:  {
					name:     'Other User',
					nickname: 'OtherUser',
					email:    otherUser.email,
					roles:    [],
					auth:     { type: 'password', secret: otherUser.secret },
				},
			}).then((user) => {
				cy.task('backendApiPut', {
					token: token,
					path:  `/api/users/${user.id}/permissions`,
					data:  {
						visibility:  'user',
						proxy_hosts: 'view',
					},
				});
				cy.getToken(null, { identity: otherUser.email, secret: otherUser.secret }).then((tok2) => {
					otherUserToken = tok2;
				});
			});

			// Non-admin user with proxy_hosts hidden
			cy.task('backendApiPost', {
				token: token,
				path:  '/api/users',
				data:  {
					name:     'No Perm User',
					nickname: 'NoPerm',
					email:    noPermUser.email,
					roles:    [],
					auth:     { type: 'password', secret: noPermUser.secret },
				},
			}).then((user) => {
				cy.task('backendApiPut', {
					token: token,
					path:  `/api/users/${user.id}/permissions`,
					data:  {
						visibility:  'user',
						proxy_hosts: 'hidden',
					},
				});
				cy.getToken(null, { identity: noPermUser.email, secret: noPermUser.secret }).then((tok3) => {
					noPermToken = tok3;
				});
			});

			// Non-admin user granted access to the admin's host via meta.proxy_host_ids
			cy.task('backendApiPost', {
				token: token,
				path:  '/api/users',
				data:  {
					name:     'Granted User',
					nickname: 'GrantedUser',
					email:    grantedUser.email,
					roles:    [],
					auth:     { type: 'password', secret: grantedUser.secret },
				},
			}).then((user) => {
				cy.task('backendApiPut', {
					token: token,
					path:  `/api/users/${user.id}/permissions`,
					data:  {
						visibility:  'user',
						proxy_hosts: 'view',
						meta:        { proxy_host_ids: [hostId] },
					},
				});
				cy.getToken(null, { identity: grantedUser.email, secret: grantedUser.secret }).then((tok4) => {
					grantedUserToken = tok4;
				});
			});
		});
	});

	it('Should return 404 for nonexistent host', () => {
		cy.task('backendApiGet', {
			token:         token,
			path:          '/api/nginx/proxy-hosts/999999/logs/summary',
			returnOnError: true,
		}).then((data) => {
			expect(data).to.have.property('error');
			expect(data.error.code).to.be.equal(404);
		});
	});

	it('Should return 403 for unauthenticated request', () => {
		cy.task('backendApiGet', {
			path:          `/api/nginx/proxy-hosts/${hostId}/logs/summary`,
			returnOnError: true,
		}).then((data) => {
			expect(data).to.have.property('error');
			expect(data.error.code).to.be.equal(403);
		});
	});

	it('Should return 403 for user without proxy_hosts permission', () => {
		cy.task('backendApiGet', {
			token:         noPermToken,
			path:          `/api/nginx/proxy-hosts/${hostId}/logs/summary`,
			returnOnError: true,
		}).then((data) => {
			expect(data).to.have.property('error');
			expect(data.error.code).to.be.equal(403);
		});
	});

	it('Should return 404 for another owner host', () => {
		cy.task('backendApiGet', {
			token:         otherUserToken,
			path:          `/api/nginx/proxy-hosts/${hostId}/logs/summary`,
			returnOnError: true,
		}).then((data) => {
			expect(data).to.have.property('error');
			expect(data.error.code).to.be.equal(404);
		});
	});

	it('Should return 200 for user granted access via meta.proxy_host_ids', () => {
		cy.task('backendApiGet', {
			token: grantedUserToken,
			path:  `/api/nginx/proxy-hosts/${hostId}/logs/summary`,
		}).then((data) => {
			expect(data).to.have.property('host_id', hostId);
			expect(data).to.have.property('period', 'last_1000_lines');
			cy.validateSwaggerSchema('get', 200, '/nginx/proxy-hosts/{hostID}/logs/summary', data);
		});
	});

	it('Should handle empty or missing access log', () => {
		cy.task('backendApiGet', {
			token:         token,
			path:          `/api/nginx/proxy-hosts/${hostId}/logs/summary`,
			returnOnError: true,
		}).then((data) => {
			// nginx may or may not have created an empty log file yet.
			if (data.error) {
				expect(data.error.code).to.be.equal(404);
			} else {
				expect(data).to.have.property('host_id', hostId);
				expect(data).to.have.property('period', 'last_1000_lines');
				expect(data.status_codes).to.deep.equal({});
				expect(data.top_paths).to.deep.equal([]);
				expect(data.top_clients).to.deep.equal([]);
			}
		});
	});

	describe('With populated log files', () => {
		const accessLogContent = [
			'[05/Jun/2026:15:00:00 +0000] HIT 200 200 - GET http logs-test.example.com "/api/v1/users" [Client 192.168.1.10] [Length 500] [Gzip 1.2] [Sent-to 127.0.0.1] "Mozilla" "referer"',
			// Upstream retry: $upstream_status contains more than one value
			'[05/Jun/2026:15:00:30 +0000] - 502, 200 200 - GET http logs-test.example.com "/api/v1/users" [Client 192.168.1.10] [Length 500] [Gzip 1.2] [Sent-to 127.0.0.1] "Mozilla" "referer"',
			'[05/Jun/2026:15:01:00 +0000] MISS 200 200 - GET http logs-test.example.com "/api/v1/users" [Client 192.168.1.10] [Length 500] [Gzip 1.2] [Sent-to 127.0.0.1] "Mozilla" "referer"',
			'[05/Jun/2026:15:02:00 +0000] HIT 304 304 - GET http logs-test.example.com "/assets/logo.png" [Client 192.168.1.11] [Length 120] [Gzip -] [Sent-to 127.0.0.1] "Mozilla" "referer"',
			'[05/Jun/2026:15:03:00 +0000] - - 404 - GET http logs-test.example.com "/notfound" [Client 192.168.1.12] [Length 230] [Gzip -] [Sent-to 127.0.0.1] "Mozilla" "referer"',
		].join('\n');

		const errorLogContent = [
			'2026/06/03 15:02:00 [warn] 123#123: *456 using cache key, client: 192.168.1.11',
			'2026/06/05 15:03:00 [error] 123#123: *457 open() "/notfound" failed, client: 192.168.1.12',
		].join('\n');

		before(() => {
			cy.task('writeMockLog', {
				hostId:  hostId,
				type:    'access',
				content: accessLogContent,
			}).then(() => {
				cy.task('writeMockLog', {
					hostId:  hostId,
					type:    'error',
					content: errorLogContent,
				});
			});
		});

		it('Should return summary statistics for access log', () => {
			cy.task('backendApiGet', {
				token: token,
				path:  `/api/nginx/proxy-hosts/${hostId}/logs/summary`,
			}).then((data) => {
				expect(data).to.have.property('host_id', hostId);
				expect(data).to.have.property('period', 'last_1000_lines');
				expect(data.status_codes).to.deep.equal({
					'200': 3,
					'304': 1,
					'404': 1,
				});
				expect(data.top_paths).to.deep.equal([
					{ path: '/api/v1/users', count: 3 },
					{ path: '/assets/logo.png', count: 1 },
					{ path: '/notfound', count: 1 },
				]);
				expect(data.top_clients).to.deep.equal([
					{ client: '192.168.1.10', count: 3 },
					{ client: '192.168.1.11', count: 1 },
					{ client: '192.168.1.12', count: 1 },
				]);
				expect(data.access_log_size_bytes).to.be.greaterThan(0);
				expect(data.error_log_size_bytes).to.be.greaterThan(0);
				cy.validateSwaggerSchema('get', 200, '/nginx/proxy-hosts/{hostID}/logs/summary', data);
			});
		});

		it('Should filter access logs with since parameter via /api/logs/tail', () => {
			const sinceTime = '2026-06-05T15:01:30Z';
			cy.task('backendApiGet', {
				token: token,
				path:  `/api/logs/tail?type=host&host_type=proxy&host_id=${hostId}&channel=access&since=${sinceTime}`,
			}).then((data) => {
				expect(data).to.have.property('exists', true);
				expect(data.lines.length).to.be.equal(2);
				expect(data.lines[0]).to.contain('15:02:00');
				expect(data.lines[1]).to.contain('15:03:00');
			});
		});

		it('Should filter error logs with since parameter via /api/logs/tail', () => {
			const sinceTime = '2026-06-04T15:00:00Z';
			cy.task('backendApiGet', {
				token: token,
				path:  `/api/logs/tail?type=host&host_type=proxy&host_id=${hostId}&channel=error&since=${sinceTime}`,
			}).then((data) => {
				expect(data).to.have.property('exists', true);
				expect(data.lines.length).to.be.equal(1);
				expect(data.lines[0]).to.contain('[error]');
			});
		});

		it('Should return 400 for invalid since parameter on /api/logs/tail', () => {
			cy.task('backendApiGet', {
				token:         token,
				path:          `/api/logs/tail?type=host&host_type=proxy&host_id=${hostId}&channel=access&since=not-a-timestamp`,
				returnOnError: true,
			}).then((data) => {
				expect(data).to.have.property('error');
				expect(data.error.code).to.be.equal(400);
			});
		});
	});
});
