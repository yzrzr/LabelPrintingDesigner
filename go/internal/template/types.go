// Package template loads, validates and migrates label templates
// (spec/schema/label-template-1.0.json).
package template

import (
	"encoding/json"
	"fmt"
)

// Template is a parsed label template. Unknown fields are kept in Raw.
type Template struct {
	SchemaVersion  string           `json:"schemaVersion"`
	Meta           Meta             `json:"meta"`
	Unit           string           `json:"unit"`
	Page           Page             `json:"page"`
	PrintProfile   PrintProfile     `json:"printProfile"`
	DataBinding    DataBinding      `json:"dataBinding"`
	VariableSchema json.RawMessage  `json:"variableSchema,omitempty"`
	Fonts          []FontRef        `json:"fonts"`
	Assets         map[string]Asset `json:"assets"`
	Elements       []Element        `json:"elements"`
	Extensions     json.RawMessage  `json:"extensions,omitempty"`

	// Raw is the original (migrated) JSON document.
	Raw json.RawMessage `json:"-"`
}

type Meta struct {
	ID                string   `json:"id"`
	Name              string   `json:"name"`
	Description       string   `json:"description"`
	Version           string   `json:"version"`
	Tags              []string `json:"tags"`
	RequiredVariables []string `json:"requiredVariables"`
	MinPrintWidth     float64  `json:"minPrintWidth"`
}

type Page struct {
	Width          float64  `json:"width"`
	Height         float64  `json:"height"`
	Orientation    string   `json:"orientation"`
	PrintDirection int      `json:"printDirection"`
	Margin         Margin   `json:"margin"`
	Media          Media    `json:"media"`
	Columns        *Columns `json:"columns"`
}

type Margin struct {
	Top    float64 `json:"top"`
	Right  float64 `json:"right"`
	Bottom float64 `json:"bottom"`
	Left   float64 `json:"left"`
}

type Media struct {
	Type   string   `json:"type"`
	Gap    *float64 `json:"gap"`
	Offset float64  `json:"offset"`
}

type Columns struct {
	Count int `json:"count"`
}

type PrintProfile struct {
	DPI        int      `json:"dpi"`
	RenderMode string   `json:"renderMode"`
	Density    *int     `json:"density"`
	Speed      *float64 `json:"speed"`
	Copies     int      `json:"copies"`
	Threshold  *int     `json:"threshold"`
}

type DataBinding struct {
	Mode      string `json:"mode"`
	Source    string `json:"source"`
	ItemAlias string `json:"itemAlias"`
	Copies    string `json:"copies"`
}

type FontRef struct {
	Family      string    `json:"family"`
	DisplayName string    `json:"displayName"`
	Faces       []FaceRef `json:"faces"`
	Fallback    []string  `json:"fallback"`
}

type FaceRef struct {
	Weight int    `json:"weight"`
	Style  string `json:"style"`
	SHA256 string `json:"sha256"`
}

type Asset struct {
	Type string `json:"type"`
	Mime string `json:"mime"`
	Data string `json:"data"`
	URL  string `json:"url"`
}

// Element is one template element. Exactly one of the typed props pointers
// is set according to Type.
type Element struct {
	ID        string  `json:"id"`
	Type      string  `json:"type"`
	Name      string  `json:"name"`
	X         float64 `json:"x"`
	Y         float64 `json:"y"`
	Width     float64 `json:"width"`
	Height    float64 `json:"height"`
	Rotation  int     `json:"rotation"`
	Locked    bool    `json:"locked"`
	Hidden    bool    `json:"hidden"`
	Printable *bool   `json:"printable"`
	VisibleIf string  `json:"visibleIf"`
	ShowOn    string  `json:"showOn"`

	Text    *TextProps    `json:"-"`
	Image   *ImageProps   `json:"-"`
	Barcode *BarcodeProps `json:"-"`
	QRCode  *QRCodeProps  `json:"-"`
	Line    *LineProps    `json:"-"`
	Rect    *RectProps    `json:"-"`
	List    *ListProps    `json:"-"`
	Stack   *StackProps   `json:"-"`
}

// IsPrintable reports whether the element is output at all.
func (e *Element) IsPrintable() bool {
	return !e.Hidden && (e.Printable == nil || *e.Printable)
}

func (e *Element) UnmarshalJSON(b []byte) error {
	type common Element
	var raw struct {
		common
		Props json.RawMessage `json:"props"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	*e = Element(raw.common)
	props := raw.Props
	if len(props) == 0 {
		props = []byte("{}")
	}
	var target any
	switch e.Type {
	case "text":
		e.Text = &TextProps{}
		target = e.Text
	case "image":
		e.Image = &ImageProps{}
		target = e.Image
	case "barcode":
		e.Barcode = &BarcodeProps{}
		target = e.Barcode
	case "qrcode":
		e.QRCode = &QRCodeProps{}
		target = e.QRCode
	case "line":
		e.Line = &LineProps{}
		target = e.Line
	case "rect":
		e.Rect = &RectProps{}
		target = e.Rect
	case "list":
		e.List = &ListProps{}
		target = e.List
	case "stack":
		e.Stack = &StackProps{}
		target = e.Stack
	default:
		return fmt.Errorf("element %q: unknown type %q", e.ID, e.Type)
	}
	if err := json.Unmarshal(props, target); err != nil {
		return fmt.Errorf("element %q props: %w", e.ID, err)
	}
	return nil
}

type FontSpec struct {
	Family string  `json:"family"`
	Size   float64 `json:"size"`
	Weight int     `json:"weight"`
	Italic bool    `json:"italic"`
}

type TextProps struct {
	Content       string   `json:"content"`
	Font          FontSpec `json:"font"`
	Underline     bool     `json:"underline"`
	Strikethrough bool     `json:"strikethrough"`
	LetterSpacing float64  `json:"letterSpacing"`
	LineHeight    float64  `json:"lineHeight"`
	Align         string   `json:"align"`
	VAlign        string   `json:"vAlign"`
	Overflow      string   `json:"overflow"`
	MinFontSize   float64  `json:"minFontSize"`
	MaxLines      int      `json:"maxLines"`
	Padding       float64  `json:"padding"`
	Reverse       bool     `json:"reverse"`
}

type ImageProps struct {
	Src       string `json:"src"`
	Fit       string `json:"fit"`
	Dither    string `json:"dither"`
	Threshold *int   `json:"threshold"`
	Invert    bool   `json:"invert"`
}

type BarcodeProps struct {
	Symbology     string         `json:"symbology"`
	Content       string         `json:"content"`
	ModuleWidth   float64        `json:"moduleWidth"`
	Ratio         float64        `json:"ratio"`
	Checksum      bool           `json:"checksum"`
	BarHeight     *float64       `json:"barHeight"`
	QuietZone     bool           `json:"quietZone"`
	Align         string         `json:"align"`
	HumanReadable *HumanReadable `json:"humanReadable"`
}

type HumanReadable struct {
	Show     *bool     `json:"show"`
	Position string    `json:"position"`
	Font     *FontSpec `json:"font"`
	Gap      *float64  `json:"gap"`
}

type QRCodeProps struct {
	Content    string   `json:"content"`
	ECLevel    string   `json:"ecLevel"`
	Version    int      `json:"version"`
	ModuleSize *float64 `json:"moduleSize"`
	QuietZone  int      `json:"quietZone"`
	Encoding   string   `json:"encoding"`
}

type LineProps struct {
	X2        float64   `json:"x2"`
	Y2        float64   `json:"y2"`
	Thickness float64   `json:"thickness"`
	Style     string    `json:"style"`
	Dash      []float64 `json:"dash"`
}

type RectProps struct {
	BorderWidth *float64 `json:"borderWidth"`
	Fill        string   `json:"fill"`
	Radius      float64  `json:"radius"`
}

type ListSection struct {
	Height   float64   `json:"height"`
	Elements []Element `json:"elements"`
}

// StackProps is a vertical-flow container; its children are laid out top to bottom.
type StackProps struct {
	Elements []Element `json:"elements"`
}

type ListProps struct {
	Source            string             `json:"source"`
	ItemAlias         string             `json:"itemAlias"`
	RowHeight         float64            `json:"rowHeight"`
	Overflow          string             `json:"overflow"`
	Header            *ListSection       `json:"header"`
	Row               ListSection        `json:"row"`
	Footer            *ListSection       `json:"footer"`
	RowSeparator      *RowSeparator      `json:"rowSeparator"`
	TruncateIndicator *TruncateIndicator `json:"truncateIndicator"`
}

type RowSeparator struct {
	Thickness float64 `json:"thickness"`
	Style     string  `json:"style"`
}

type TruncateIndicator struct {
	Content string   `json:"content"`
	Font    FontSpec `json:"font"`
	Align   string   `json:"align"`
}
