module github.com/yzrzr/LabelPrintingDesigner/examples/host-backend

go 1.24.0

toolchain go1.24.5

require github.com/yzrzr/LabelPrintingDesigner/go v0.0.0

require (
	github.com/boombuler/barcode v1.1.0 // indirect
	github.com/santhosh-tekuri/jsonschema/v5 v5.3.1 // indirect
	golang.org/x/image v0.33.0 // indirect
	golang.org/x/text v0.31.0 // indirect
)

replace github.com/yzrzr/LabelPrintingDesigner/go => ../../go
