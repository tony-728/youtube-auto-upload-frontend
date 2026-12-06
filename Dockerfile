FROM nginx:stable-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html styles.css app.js api.js drafts.js thumbnails.js review.js queue.js /usr/share/nginx/html/
EXPOSE 8765
