/// <reference types="cypress" />

describe('Logs endpoints', () => {
	const domain = 'logged.example.com';
	let token;
	let hostId;

	const tail = (query) => cy.task('backendApiGet', { token, path: `/api/logs/tail?${query}` });
	const hostLog = (extra = '') => tail(`type=host&host_type=proxy&host_id=${hostId}&channel=access${extra}`);

	before(() => {
		cy.resetUsers();
		cy.getToken().then((tok) => {
			token = tok;
			cy.createProxyHost(token, { domain_names: [domain] }).then((host) => {
				hostId = host.id;
			});
			// Until this comes from the example site, requests may still go to the default site
			cy.waitForResponse(`http://${domain}/echo-headers`, (res) => res.body.includes(`host=${domain}`));
			cy.waitForResponse(`http://${domain}/not-there-one`, 404);
			cy.waitForResponse(`http://${domain}/not-there-two`, 404);
		});
	});

	after(() => {
		cy.task('backendApiDelete', { token, path: `/api/nginx/proxy-hosts/${hostId}` });
	});

	it('Should list the host as a source', () => {
		cy.task('backendApiGet', { token, path: '/api/logs/sources' }).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/logs/sources', data);
			expect(data.hosts.proxy).to.deep.include({ id: hostId, label: domain });
		});
	});

	it('Should show requests made to the host', () => {
		hostLog().then((data) => {
			cy.validateSwaggerSchema('get', 200, '/logs/tail', data);
			expect(data.exists).to.equal(true);
			expect(data.lines.join('\n')).to.contain('/echo-headers').and.contain('/not-there-one');
		});
		cy.task('backendApiGet', { token, path: `/api/nginx/proxy-hosts/${hostId}/logs` }).then((data) => {
			expect(data.logs).to.contain('/not-there-one');
		});
	});

	it('Should search and limit the lines', () => {
		hostLog('&search=NOT-THERE-ONE').then((data) => {
			expect(data.lines).to.not.be.empty;
			for (const line of data.lines) {
				expect(line).to.contain('/not-there-one');
			}
		});
		hostLog('&lines=1').then((data) => {
			expect(data.lines).to.have.length(1);
			expect(data.lines[0]).to.contain('/not-there-two');
		});
	});

	it('Should say when there is no log yet', () => {
		tail('type=host&host_type=dead&host_id=999999&channel=access').then((data) => {
			expect(data).to.deep.equal({ lines: [], size: 0, truncated: false, exists: false });
		});
	});

	it('Should show the system log', () => {
		tail('type=system').then((data) => {
			expect(data.exists).to.equal(true);
			expect(data.lines).to.not.be.empty;
		});
	});

	it('Should refuse anything that is not a log', () => {
		const queries = [
			'',
			'type=../../etc/passwd',
			'type=host',
			'type=host&host_type=../proxy&host_id=1&channel=access',
			'type=host&host_type=proxy&host_id=../1&channel=access',
			'type=host&host_type=proxy&host_id=1&channel=../access',
			'type=system&lines=0',
			'type=system&lines=1001',
			'type=system&level=LOUD',
		];
		for (const query of queries) {
			cy.apiRequest(token, { url: `/api/logs/tail?${query}` }).then((res) => {
				expect(res.status, query).to.equal(400);
			});
		}
	});
});
