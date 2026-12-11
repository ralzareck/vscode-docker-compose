
/* 
 * Sample covering every injection rule and the base YAML constructs.
 * Note the escaped \${HOME} so the template literal keeps the literal ${...} text.
 */
export const SAMPLE_EXTENSION = `name: my-stack
x-common: &default
  restart: unless-stopped
services:
  web:
    image: nginx:1.27
    build:
      context: ./web
      dockerfile: Dockerfile
      target: dev
    ports:
      - "8080:80"
    environment:
      DEBUG: true
    depends_on:
      db:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost"]
      interval: 30s
    volumes:
      - ./site:/usr/share/nginx/html:ro
    networks:
      - frontend
    deploy:
      replicas: 3
      resources:
        limits:
          memory: 512M
  db:
    image: postgres:16
    restart: always
    networks:
      frontend:
        aliases:
          - database
networks:
  frontend:
    driver: bridge
volumes:
  data:
    external: true
`;

/* 
 * Sample with version covering every injection rule and the base YAML constructs. 
 * Note the escaped \${HOME} so the template literal keeps the literal ${...} text.
 */
export const SAMPLE_GRAMMAR_TEST = `# docker-compose syntax test
name: my-stack
version: "3.9"
x-common: &default
  restart: unless-stopped
  environment:
    - HOME=\${HOME}
services:
  web:
    image: nginx:1.27
    build:
      context: ./web
      dockerfile: Dockerfile
      target: dev
    ports:
      - "8080:80"
    environment:
      DEBUG: true
    depends_on:
      db:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost"]
      interval: 30s
    volumes:
      - ./site:/usr/share/nginx/html:ro
    networks:
      - frontend
    deploy:
      replicas: 3
      resources:
        limits:
          memory: 512M
  db:
    image: postgres:16
    restart: always
    networks:
      frontend:
        aliases:
          - database
networks:
  frontend:
    driver: bridge
volumes:
  data:
    external: true
`;

export const SAMPLE_HOVER = `name: my-stack
services:
  web:
    image: nginx:1.27
    build:
      context: ./web
      target: dev
    depends_on:
      db:
        condition: service_healthy
    ports:
      - "8080:80"
    restart: always
x-custom: {}
networks:
  frontend:
    driver: bridge
`;


export const SAMPLE_SYMBOL = `name: my-stack
services:
  web:
    image: nginx:1.27
    ports:
      - "8080:80"
    logging:
  db:
    image: postgres:16

volumes:
  data: {}

x-custom: value
`;