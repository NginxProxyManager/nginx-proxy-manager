/// <reference types="cypress" />

describe('Basic API checks', () => {
	it('Should return a valid health payload', () => {
		cy.task('backendApiGet', {
			path: '/api/',
		}).then((data) => {
			// Check the swagger schema:
			cy.validateSwaggerSchema('get', 200, '/', data);
		});
	});

	it('Should report the database as set up', () => {
		cy.task('backendApiGet', {
			path: '/api/',
		}).then((data) => {
			expect(data.db_setup).to.be.equal(true);
		});
	});

	it('Should refuse a database setup once a database is in use', () => {
		cy.task('backendApiPost', {
			path:          '/api/setup/database',
			data:          { driver: 'sqlite' },
			returnOnError: true,
		}).then((res) => {
			expect(res).to.have.property('error');
			expect(res.error.code).to.equal(403);
		});
	});

	it('Should return a valid schema payload', () => {
		cy.task('backendApiGet', {
			path: `/api/schema?ts=${Date.now()}`,
		}).then((data) => {
			expect(data.openapi).to.be.equal('3.1.0');
		});
	});

	it('Should return a valid payload for version check', () => {
		cy.task('backendApiGet', {
			path: `/api/version/check?ts=${Date.now()}`,
		}).then((data) => {
			cy.validateSwaggerSchema('get', 200, '/version/check', data);
		});
	});
});
