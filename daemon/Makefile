.PHONY: build test check clean

build:
	go build -o bin/chatbot-daemon ./cmd/chatbot-daemon

test:
	go test -count=1 ./...

check:
	go vet ./...

clean:
	rm -rf bin/
