---
# https://vitepress.dev/reference/default-theme-home-page
layout: home

hero:
  name: "Nginx Proxy Manager"
  tagline: Expose your services easily and securely
  actions:
    - theme: brand
      text: Get Started
      link: /guide/
    - theme: alt
      text: GitHub
      link: https://github.com/NginxProxyManager/nginx-proxy-manager

features:
  - title: Proxy Hosts
    icon: "<svg viewBox='0 0 24 24' aria-hidden='true'><path d='M3 12h13'/><path d='M12 8l4 4l-4 4'/><path d='M20 5v14'/></svg>"
    details: Expose your private network Web services and get connected anywhere.
  - title: Free SSL
    icon: "<svg viewBox='0 0 24 24' aria-hidden='true'><rect x='5' y='11' width='14' height='10' rx='2'/><path d='M8 11v-4a4 4 0 0 1 8 0v4'/><path d='M12 15v2'/></svg>"
    details: Built in Let’s Encrypt support allows you to secure your Web services at no cost to you. The certificates even renew themselves!
  - title: Beautiful UI
    icon: "<svg viewBox='0 0 24 24' aria-hidden='true'><rect x='3' y='4' width='18' height='16' rx='2'/><path d='M3 9h18'/><path d='M9 9v11'/></svg>"
    details: Based on Tabler, the interface is a pleasure to use. Configuring a server has never been so fun.
  - title: Access Lists
    icon: "<svg viewBox='0 0 24 24' aria-hidden='true'><path d='M12 3a12 12 0 0 0 8.500 3a12 12 0 0 1 -8.500 15a12 12 0 0 1 -8.500 -15a12 12 0 0 0 8.500 -3'/><path d='M9 12l2 2l4 -4'/></svg>"
    details: Put basic HTTP authentication or IP address rules in front of any host.
  - title: Multiple Users
    icon: "<svg viewBox='0 0 24 24' aria-hidden='true'><circle cx='9' cy='7' r='4'/><path d='M3 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2'/><path d='M16 3.130a4 4 0 0 1 0 7.750'/><path d='M21 21v-2a4 4 0 0 0 -3 -3.850'/></svg>"
    details: Configure other users to either view or manage their own hosts. Full access permissions are available.
  - title: Docker FTW
    icon: "<svg viewBox='0 0 24 24' aria-hidden='true'><path d='M12 3l8 4.500v9l-8 4.500l-8 -4.500v-9z'/><path d='M12 12l8 -4.500'/><path d='M12 12v9'/><path d='M12 12l-8 -4.500'/></svg>"
    details: Built as a Docker image, so there's one container to run and upgrading is just a pull away.
---

<div class="quick-start">
<div>

## Up and running in minutes

1. Save this as `docker-compose.yml`
2. Run `docker compose up -d`
3. Open `http://<your-server>:81` and follow the setup

See the [full setup instructions](/setup/) for more options.

</div>

```yml
services:
  app:
    image: 'jc21/nginx-proxy-manager:{{VERSION}}'
    restart: unless-stopped
    ports:
      - '80:80'
      - '81:81'
      - '443:443'
    volumes:
      - ./data:/data
      - ./letsencrypt:/etc/letsencrypt
```

</div>
