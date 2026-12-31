FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
ENV BIND=0.0.0.0
EXPOSE 8787
# compose.yml sets the account that owns your media folder instead.
USER 1000:1000
# The most Node may keep in its main memory area. In all it can use somewhat more. 5,000 books fit in half of this.
CMD ["node", "--max-old-space-size=512", "src/main.ts"]
