FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS node

# Only Node itself, the libraries it needs (libatomic just on Intel and AMD) and Fablarr. No shell, npm or other tools that would need security updates.
FROM scratch
COPY --from=node /lib/ld-musl-*.so.1 /lib/
COPY --from=node /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/libatomic.so* /usr/lib/
COPY --from=node /usr/local/bin/node /usr/local/bin/
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
# There's no /tmp, so large sorts use the data folder.
ENV PATH=/usr/local/bin BIND=0.0.0.0 SQLITE_TMPDIR=/config
EXPOSE 8787
# compose.yml sets the account that owns your media folder instead.
USER 1000:1000
# The most Node may keep in its main memory area. In all it can use somewhat more. 5,000 books fit in half of this.
CMD ["node", "--max-old-space-size=512", "src/main.ts"]
