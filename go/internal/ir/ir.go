// Package ir defines the resolved layout IR (spec/schema/ir-1.0.json): per
// label, a list of absolute primitives in printer dots. It depends only on
// DPI and label size, never on a printer.
package ir

// Version is the IR version produced by this SDK.
const Version = "1.0"

type Document struct {
	IRVersion      string    `json:"irVersion"`
	TemplateID     string    `json:"templateId,omitempty"`
	DPI            int       `json:"dpi"`
	WidthDots      int       `json:"widthDots"`
	HeightDots     int       `json:"heightDots"`
	PrintDirection int       `json:"printDirection"`
	Media          Media     `json:"media"`
	Warnings       []Warning `json:"warnings"`
	Pages          []Page    `json:"pages"`
}

type Media struct {
	Type       string  `json:"type"`
	GapMm      float64 `json:"gapMm"`
	OffsetMm   float64 `json:"offsetMm"`
	GapDots    int     `json:"gapDots"`
	OffsetDots int     `json:"offsetDots"`
}

type Warning struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	ElementID string `json:"elementId,omitempty"`
}

type Page struct {
	Index  int  `json:"index"`
	Record int  `json:"record"`
	Page   int  `json:"page"`
	Pages  int  `json:"pages"`
	Copies int  `json:"copies"`
	Ops    []Op `json:"ops"`
}

// Rect is an integer rectangle in dots.
type Rect struct {
	X int `json:"x"`
	Y int `json:"y"`
	W int `json:"w"`
	H int `json:"h"`
}

// Op is one drawing primitive. Only the fields relevant to Op are set.
type Op struct {
	Op        string `json:"op"`
	ElementID string `json:"elementId,omitempty"`
	Rotation  int    `json:"rotation,omitempty"`
	Frame     *Rect  `json:"frame,omitempty"`

	X  int `json:"x"`
	Y  int `json:"y"`
	W  int `json:"w"`
	H  int `json:"h"`
	X1 int `json:"x1,omitempty"`
	Y1 int `json:"y1,omitempty"`
	X2 int `json:"x2,omitempty"`
	Y2 int `json:"y2,omitempty"`

	// bitmap
	Data string `json:"data,omitempty"`
	Clip *Rect  `json:"clip,omitempty"`

	// text
	Role              string     `json:"role,omitempty"`
	Text              string     `json:"text,omitempty"`
	Font              *Font      `json:"font,omitempty"`
	LetterSpacingDots float64    `json:"letterSpacingDots,omitempty"`
	LineHeightDots    float64    `json:"lineHeightDots,omitempty"`
	Reverse           bool       `json:"reverse,omitempty"`
	Underline         bool       `json:"underline,omitempty"`
	Strikethrough     bool       `json:"strikethrough,omitempty"`
	Lines             []TextLine `json:"lines,omitempty"`
	Raster            *Raster    `json:"raster,omitempty"`

	// barcode
	Symbology  string `json:"symbology,omitempty"`
	ModuleDots int    `json:"moduleDots,omitempty"`
	Bars       []int  `json:"bars,omitempty"`
	QuietDots  int    `json:"quietDots,omitempty"`
	HRI        string `json:"hri,omitempty"`

	// qrcode
	ECLevel   string   `json:"ecLevel,omitempty"`
	Version   int      `json:"version,omitempty"`
	Mask      *int     `json:"mask,omitempty"`
	Size      int      `json:"size,omitempty"`
	QuietZone int      `json:"quietZone,omitempty"`
	Matrix    []string `json:"matrix,omitempty"`

	// line
	ThicknessDots int    `json:"thicknessDots,omitempty"`
	Style         string `json:"style,omitempty"`
	DashDots      []int  `json:"dashDots,omitempty"`

	// rect
	BorderDots int    `json:"borderDots,omitempty"`
	Fill       string `json:"fill,omitempty"`
	RadiusDots int    `json:"radiusDots,omitempty"`
}

type Font struct {
	Family         string  `json:"family"`
	ResolvedFamily string  `json:"resolvedFamily,omitempty"`
	SHA256         string  `json:"sha256,omitempty"`
	SizePt         float64 `json:"sizePt"`
	SizeDots       float64 `json:"sizeDots"`
	Weight         int     `json:"weight"`
	Italic         bool    `json:"italic,omitempty"`
}

type TextLine struct {
	Text         string  `json:"text"`
	X            int     `json:"x"`
	Baseline     int     `json:"baseline"`
	Width        float64 `json:"width"`
	ExtraSpacing float64 `json:"extraSpacing,omitempty"`
}

type Raster struct {
	W    int    `json:"w"`
	H    int    `json:"h"`
	Data string `json:"data"`
}
