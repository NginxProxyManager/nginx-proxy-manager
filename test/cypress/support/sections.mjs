/**
 * Every type of item that a user can be given permissions on.
 *
 * permission:  Name used by /users/{userID}/permissions
 * path:        API path of the collection
 * create:      Payload that creates an item. Takes a number, unique to the item within a spec.
 * update:      Payload that changes the item, null when the API has no update for it
 * canToggle:   Has enable and disable endpoints
 */
export const sections = [
	{
		permission: 'proxy_hosts',
		path:       '/api/nginx/proxy-hosts',
		create:     (n) => ({
			domain_names:   [`section-proxy-${n}.example.com`],
			forward_scheme: 'http',
			forward_host:   'examplesite',
			forward_port:   80,
		}),
		update:     { forward_port: 8080 },
		canToggle:  true,
	},
	{
		permission: 'redirection_hosts',
		path:       '/api/nginx/redirection-hosts',
		create:     (n) => ({
			domain_names:        [`section-redirection-${n}.example.com`],
			forward_scheme:      'http',
			forward_http_code:   301,
			forward_domain_name: 'example.com',
		}),
		update:     { forward_http_code: 302 },
		canToggle:  true,
	},
	{
		permission: 'dead_hosts',
		path:       '/api/nginx/dead-hosts',
		create:     (n) => ({
			domain_names: [`section-dead-${n}.example.com`],
		}),
		update:     { domain_names: ['section-dead-changed.example.com'] },
		canToggle:  true,
	},
	{
		permission: 'streams',
		path:       '/api/nginx/streams',
		create:     (n) => ({
			incoming_port:   1510 + n,
			forwarding_host: 'examplesite',
			forwarding_port: 80,
			tcp_forwarding:  true,
			udp_forwarding:  false,
		}),
		update:     { forwarding_port: 8080 },
		canToggle:  true,
	},
	{
		permission: 'access_lists',
		path:       '/api/nginx/access-lists',
		create:     (n) => ({
			name:    `Section Access List ${n}`,
			items:   [{ username: `section-user-${n}`, password: 'section-pass' }],
			clients: [{ address: `10.0.0.${n}`, directive: 'allow' }],
		}),
		update:     { name: 'Section Access List Changed' },
		canToggle:  false,
	},
	{
		permission: 'certificates',
		path:       '/api/nginx/certificates',
		create:     (n) => ({
			provider:  'other',
			nice_name: `Section Certificate ${n}`,
		}),
		update:     null,
		canToggle:  false,
	},
];

/**
 * The same access to every section
 *
 * @param {string}  level       hidden, view or manage
 * @param {string}  visibility  user or all
 */
export const allSections = (level, visibility) => Object.assign(
	{ visibility },
	...sections.map((section) => ({ [section.permission]: level })),
);

/**
 * Every request that changes an existing item
 */
export const changesTo = (section, id) => [
	section.update && { method: 'PUT', url: `${section.path}/${id}`, body: section.update },
	section.canToggle && { method: 'POST', url: `${section.path}/${id}/disable` },
	section.canToggle && { method: 'POST', url: `${section.path}/${id}/enable` },
	{ method: 'DELETE', url: `${section.path}/${id}` },
].filter(Boolean);
