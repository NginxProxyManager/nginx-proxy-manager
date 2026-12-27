/// <reference types="cypress" />

import { allSections } from '../../support/sections.mjs';

describe('Finding your way around', () => {
	const pages = [
		{ path: '/', title: 'Dashboard' },
		{ path: '/nginx/proxy', title: 'Proxy Hosts' },
		{ path: '/nginx/redirection', title: 'Redirection Hosts' },
		{ path: '/nginx/stream', title: 'Streams' },
		{ path: '/nginx/404', title: '404 Hosts' },
		{ path: '/access', title: 'Access Lists' },
		{ path: '/certificates', title: 'Certificates' },
		{ path: '/users', title: 'Users' },
		{ path: '/audit-log', title: 'Audit Logs' },
		{ path: '/logs', title: 'Logs' },
		{ path: '/settings', title: 'Settings' },
	];

	let limited;

	before(() => {
		cy.resetUsers();
		cy.getToken().then((token) => {
			cy.createUser(token, {
				email:       'ui-limited@example.com',
				permissions: { ...allSections('hidden', 'user'), proxy_hosts: 'view', dead_hosts: 'manage' },
			}).then((user) => {
				limited = { identity: user.email, secret: user.secret };
			});
		});
	});

	for (const { path, title } of pages) {
		it(`Admin can open ${path}`, () => {
			cy.visitAs(path);
			cy.contains('h2', title);
			cy.get('.alert-danger').should('not.exist');
		});
	}

	it('A page that does not exist says so', () => {
		cy.visitAs('/not-a-page');
		cy.contains('You just found an error page');
	});

	it('Limited users only see the menu items they can use', () => {
		cy.visitAs('/', limited);
		cy.contains('h2', 'Dashboard');
		cy.contains('Standard User');

		cy.get('#navbar-menu').within(() => {
			cy.contains('Hosts').click();
			cy.contains('a', 'Proxy Hosts').should('be.visible');
			cy.contains('a', '404 Hosts').should('be.visible');
			for (const title of ['Redirection Hosts', 'Streams', 'Access Lists', 'Certificates', 'Users', 'Audit Logs', 'Settings']) {
				cy.contains('a', title).should('not.exist');
			}
		});
	});

	it('Limited users are only offered to add what they can manage', () => {
		cy.visitAs('/nginx/404', limited);
		cy.contains('There are no 404 Hosts');
		cy.contains('button', 'Add 404 Host').should('be.visible');

		cy.visitAs('/nginx/proxy', limited);
		cy.contains('There are no Proxy Hosts');
		cy.contains('button', 'Add Proxy Host').should('not.exist');
	});

	it('Limited users cannot open the other pages by their address', () => {
		for (const path of ['/users', '/settings', '/audit-log', '/logs', '/nginx/stream', '/certificates']) {
			cy.visitAs(path, limited);
			cy.contains('You do not have access to view this.');
		}
	});

	it('Remembers the language', () => {
		cy.visitAs('/');
		cy.get('header .dropdown-toggle').filter(':visible').first().click();
		cy.get('header a[href="/locale/de"]').filter(':visible').click();
		cy.get('html').should('have.attr', 'lang').and('match', /^de/);
		cy.contains('Proxy Hosts').should('exist');
		cy.contains('Einstellungen').should('exist');
		cy.reload();
		cy.contains('Einstellungen').should('exist');
	});

	it('Remembers the theme', () => {
		const theme = () => cy.get('[data-bs-theme]').first().invoke('attr', 'data-bs-theme');

		cy.visitAs('/');
		cy.contains('h2', 'Dashboard');
		// Only the button of the theme that is not active can be seen
		cy.get('header .hide-theme-dark, header .hide-theme-light').filter(':visible').first().click();
		theme().then((chosen) => {
			cy.reload();
			cy.contains('h2', 'Dashboard');
			theme().should('equal', chosen);

			cy.get('header .hide-theme-dark, header .hide-theme-light').filter(':visible').first().click();
			theme().should('not.equal', chosen);
		});
	});
});
