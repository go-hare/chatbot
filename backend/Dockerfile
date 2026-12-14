FROM --platform=$BUILDPLATFORM golang:1.26.5-alpine AS build
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -buildvcs=false -trimpath -ldflags="-s -w" -o /out/im ./services/im/cmd \
    && CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -buildvcs=false -trimpath -ldflags="-s -w" -o /out/gateway ./gateway

FROM alpine:3.22 AS runtime
RUN apk add --no-cache ca-certificates tzdata \
    && mkdir -p /app /data/uploads \
    && chown -R 65532:65532 /app /data
WORKDIR /app
USER 65532:65532

FROM runtime AS im
COPY --from=build /out/im /app/im
COPY services/im/resources/config.container.yaml /app/config.yaml
COPY services/im/resources/config.postgres.yaml /app/config.postgres.yaml
EXPOSE 8810 8811
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=6 \
    CMD wget -q -O /dev/null http://127.0.0.1:8811/ready
ENTRYPOINT ["/app/im"]
CMD ["-c", "/app/config.yaml"]

FROM runtime AS gateway
COPY --from=build /out/gateway /app/gateway
COPY gateway/resources/config.container.yaml /app/config.yaml
COPY gateway/resources/release.json /app/release.json
ENV UPLOADS_DIR=/data/uploads \
    CHATBOT_RELEASE_MANIFEST_PATH=/app/release.json
VOLUME ["/data/uploads"]
EXPOSE 7900
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=6 \
    CMD wget -q -O /dev/null http://127.0.0.1:7900/api/health
ENTRYPOINT ["/app/gateway"]
CMD ["-c", "/app/config.yaml"]
