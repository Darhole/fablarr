FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
ENV BIND=0.0.0.0
EXPOSE 8787
USER 501:20
CMD ["node", "src/main.ts"]
