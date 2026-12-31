FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
ENV BIND=0.0.0.0
EXPOSE 8787
USER 501:20
# Node's working memory stops growing here. 5,000 books need about half of it.
CMD ["node", "--max-old-space-size=512", "src/main.ts"]
