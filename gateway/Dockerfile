FROM public.ecr.aws/docker/library/golang:1.27-alpine AS build
WORKDIR /src
ARG GOPROXY=https://proxy.golang.org|https://goproxy.cn|direct
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
COPY internal ./internal
RUN CGO_ENABLED=0 go build -trimpath -o /llm-gateway .

FROM alpine:3.23
RUN apk add --no-cache ca-certificates tzdata
COPY --from=build /llm-gateway /usr/local/bin/llm-gateway
USER 65534
ENTRYPOINT ["/usr/local/bin/llm-gateway"]
